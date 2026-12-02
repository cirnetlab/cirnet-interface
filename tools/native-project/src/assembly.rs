use cirnet_project_manager::format::{
    Digest,
    engineering::{
        AssemblyInstance, AuthoredAssembly, AuthoredLibrary, BoardMount, BoardPlacement,
        BoardReference, ContactBinding, EngineeringDocument, FlexibleLead, Id, InstanceReference,
        LibraryReference, MountMode, PhysicalPart, PinnedResource, Transform,
    },
};
use serde::{Deserialize, Deserializer, de::Error};
use serde_json::Number;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Placement {
    Board {
        instance: Id,
        library: Id,
        board: Id,
        revision: Id,
        #[serde(deserialize_with = "coordinates")]
        translation_mm: [f64; 3],
    },
    Component {
        instance: Id,
        schematic_instance: Id,
        #[serde(deserialize_with = "coordinates")]
        translation_mm: [f64; 3],
    },
    RigidMount {
        instance: Id,
        board: Id,
        anchor: Id,
        quarter_turns: u8,
    },
    FlexibleMount {
        instance: Id,
        board: Id,
        profile: Id,
        profile_revision: Id,
        transform: PlacementTransform,
        routes: [FlexibleRoute; 2],
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct FlexibleRoute {
    pub(crate) terminal: Id,
    pub(crate) contact: Id,
    #[serde(deserialize_with = "control_points")]
    control_points_mm: Vec<[f64; 3]>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PlacementTransform {
    #[serde(deserialize_with = "coordinates")]
    translation_mm: [f64; 3],
    #[serde(deserialize_with = "coordinates")]
    rotation_xyzw: [f64; 4],
    #[serde(deserialize_with = "coordinates")]
    scale: [f64; 3],
}

pub(crate) fn coordinates<'de, D, const N: usize>(input: D) -> Result<[f64; N], D::Error>
where
    D: Deserializer<'de>,
    [Number; N]: Deserialize<'de>,
{
    finite_coordinates(<[Number; N]>::deserialize(input)?)
}

fn control_points<'de, D: Deserializer<'de>>(input: D) -> Result<Vec<[f64; 3]>, D::Error> {
    Vec::<[Number; 3]>::deserialize(input)?
        .into_iter()
        .map(finite_coordinates)
        .collect()
}

// Tagged Serde requests buffer decimals as lossless JSON numbers. Convert only
// the pose and geometry fields that Format stores as floating point values.
fn finite_coordinates<E: Error, const N: usize>(values: [Number; N]) -> Result<[f64; N], E> {
    let mut result = [0.0; N];
    for (index, value) in values.iter().enumerate() {
        result[index] = value
            .as_f64()
            .filter(|value| value.is_finite())
            .ok_or_else(|| E::custom("Placement coordinates must be finite."))?;
    }
    Ok(result)
}

pub(crate) fn source_library<'a>(
    placement: &'a Placement,
    schematic: &'a EngineeringDocument,
    assembly: &'a EngineeringDocument,
) -> Result<&'a Id, String> {
    match placement {
        Placement::Board { library, .. } => Ok(library),
        Placement::Component {
            schematic_instance, ..
        } => Ok(&part(schematic, schematic_instance)?
            .component
            .library
            .library
            .resource),
        Placement::RigidMount { instance, .. } | Placement::FlexibleMount { instance, .. } => {
            let EngineeringDocument::AuthoredAssembly(assembly) = assembly else {
                return Err("Mounting requires a native assembly 1.1.".into());
            };
            Ok(&physical_part(assembly, instance)?
                .component
                .library
                .library
                .resource)
        }
    }
}

pub(crate) fn mounting_board<'a>(
    selection: &Placement,
    document: &'a EngineeringDocument,
) -> Result<Option<&'a BoardReference>, String> {
    let board = match selection {
        Placement::RigidMount { board, .. } | Placement::FlexibleMount { board, .. } => board,
        _ => return Ok(None),
    };
    let EngineeringDocument::AuthoredAssembly(document) = document else {
        return Err("Mounting requires a native assembly 1.1.".into());
    };
    document
        .boards
        .iter()
        .flatten()
        .find(|placement| placement.instance == *board)
        .map(|placement| Some(&placement.board))
        .ok_or_else(|| "Select a placed breadboard.".into())
}

fn physical_part<'a>(
    document: &'a AuthoredAssembly,
    instance: &Id,
) -> Result<&'a PhysicalPart, String> {
    document
        .parts
        .iter()
        .flatten()
        .find(|part| part.instance == *instance)
        .ok_or_else(|| "Select an instance with an authored physical package.".into())
}

fn part<'a>(
    schematic: &'a EngineeringDocument,
    id: &Id,
) -> Result<&'a cirnet_project_manager::format::engineering::SchematicInstance, String> {
    let drawing = match schematic {
        EngineeringDocument::AuthoredSchematic(drawing) => &drawing.schematic,
        EngineeringDocument::Schematic(drawing) => drawing,
        _ => return Err("Select a native schematic.".into()),
    };
    drawing
        .instances
        .iter()
        .find(|part| part.id == *id)
        .ok_or_else(|| "The schematic instance is no longer available.".into())
}

pub(crate) fn place(
    document: &mut EngineeringDocument,
    schematic: &EngineeringDocument,
    schematic_source: PinnedResource,
    library: &AuthoredLibrary,
    library_revision: &Digest,
    mounting_board: Option<&cirnet_project_manager::format::engineering::BoardDefinition>,
    selection: Placement,
) -> Result<(), String> {
    let EngineeringDocument::AuthoredAssembly(document) = document else {
        return Err("Placement requires a native assembly 1.1.".into());
    };
    if let Placement::RigidMount {
        instance,
        board,
        anchor,
        quarter_turns,
    } = selection
    {
        return mount_rigid(
            document,
            library,
            library_revision,
            mounting_board.ok_or("Select an exact board revision.")?,
            instance,
            board,
            &anchor,
            quarter_turns,
        );
    }
    if let Placement::FlexibleMount {
        instance,
        board,
        profile,
        profile_revision,
        transform,
        routes,
    } = selection
    {
        return mount_flexible(
            document,
            library,
            library_revision,
            mounting_board.ok_or("Select an exact board revision.")?,
            instance,
            board,
            profile,
            profile_revision,
            Transform {
                translation_mm: transform.translation_mm,
                rotation_xyzw: transform.rotation_xyzw,
                scale: transform.scale,
            },
            routes,
        );
    }
    let (id, translation_mm) = match &selection {
        Placement::Board {
            instance,
            translation_mm,
            ..
        }
        | Placement::Component {
            instance,
            translation_mm,
            ..
        } => (instance.clone(), *translation_mm),
        Placement::RigidMount { .. } | Placement::FlexibleMount { .. } => unreachable!(),
    };
    if document.assembly.instances.iter().any(|part| part.id == id) {
        return Err("This assembly instance ID is already in use.".into());
    }
    let mut placement = AssemblyInstance {
        id: id.clone(),
        transform: Transform {
            translation_mm,
            rotation_xyzw: [0.0, 0.0, 0.0, 1.0],
            scale: [1.0; 3],
        },
        parent: None,
        model: None,
        component: None,
        schematic: None,
        anchors: None,
        name: None,
        extensions: None,
    };
    match selection {
        Placement::Board {
            board,
            revision,
            library: resource,
            ..
        } => {
            if !library
                .boards
                .iter()
                .flatten()
                .any(|row| row.id == board && row.revision == revision)
            {
                return Err("Unknown board revision in the selected library.".into());
            }
            placement.name = Some(board.to_string());
            document
                .boards
                .get_or_insert_with(Vec::new)
                .push(BoardPlacement {
                    instance: id,
                    board: BoardReference {
                        library: LibraryReference {
                            library: PinnedResource {
                                resource,
                                sha256: library_revision.clone(),
                            },
                            version: library.library.version.clone(),
                        },
                        board,
                        revision,
                    },
                });
        }
        Placement::Component {
            schematic_instance, ..
        } => {
            let part = part(schematic, &schematic_instance)?;
            let component = &part.component;
            if &component.library.library.sha256 != library_revision
                || component.library.version != library.library.version
            {
                return Err("The schematic selects a different library revision.".into());
            }
            placement.component = Some(component.clone());
            placement.schematic = Some(InstanceReference {
                document: schematic_source,
                instance: schematic_instance,
            });
            placement.name = Some(part.reference.clone());
            if let Some(package) = library.packages.iter().flatten().find(|package| {
                package.component == component.component
                    && package.component_revision == component.revision
                    && package.variant == component.variant
            }) {
                document
                    .parts
                    .get_or_insert_with(Vec::new)
                    .push(PhysicalPart {
                        instance: id,
                        component: component.clone(),
                        package: package.id.clone(),
                        package_revision: package.revision.clone(),
                        profile: None,
                        profile_revision: None,
                        geometry_revision: None,
                    });
            }
        }
        Placement::RigidMount { .. } | Placement::FlexibleMount { .. } => unreachable!(),
    }
    document.assembly.instances.push(placement);
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MountFootprint {
    mountable: bool,
    #[serde(default)]
    bridge_center_gap: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MountPin {
    id: Id,
    position_mm: MountPosition,
}

#[derive(Deserialize)]
struct MountPosition {
    x: f64,
    y: f64,
    z: f64,
}

#[derive(Deserialize)]
struct MountPackage {
    footprint: MountFootprint,
    pins: Vec<MountPin>,
}

fn mount_rigid(
    document: &mut AuthoredAssembly,
    library: &AuthoredLibrary,
    library_revision: &Digest,
    board_definition: &cirnet_project_manager::format::engineering::BoardDefinition,
    instance: Id,
    board: Id,
    anchor: &Id,
    quarter_turns: u8,
) -> Result<(), String> {
    const TOLERANCE_MM: f64 = 0.0001;
    let part = physical_part(document, &instance)?;
    if &part.component.library.library.sha256 != library_revision
        || part.component.library.version != library.library.version
    {
        return Err("The physical part selects a different library revision.".into());
    }
    let package = library
        .packages
        .iter()
        .flatten()
        .find(|package| {
            package.id == part.package
                && package.revision == part.package_revision
                && package.component == part.component.component
                && package.component_revision == part.component.revision
                && package.variant == part.component.variant
        })
        .ok_or("The exact physical package is unavailable.")?;
    let metadata: MountPackage = package
        .extensions
        .as_ref()
        .and_then(|properties| properties.values().get("cirnet.catalog-package"))
        .ok_or("The physical package has no breadboard geometry.")
        .and_then(|value| {
            serde_json::from_value(value.clone()).map_err(|_| "Invalid package geometry.")
        })?;
    let first = metadata
        .pins
        .first()
        .filter(|_| metadata.footprint.mountable)
        .ok_or("This part has no breadboard footprint.")?;
    let anchor_position = board_definition
        .contacts
        .iter()
        .find(|contact| contact.id == *anchor)
        .ok_or("Choose an existing breadboard contact.")?
        .position_mm;
    let rotate = |position: &MountPosition| {
        let MountPosition { x, y, z } = *position;
        match quarter_turns {
            0 => [x, y, z],
            1 => [z, y, -x],
            2 => [-x, y, -z],
            3 => [-z, y, x],
            _ => unreachable!(),
        }
    };
    if quarter_turns > 3 {
        return Err("Choose a quarter-turn orientation.".into());
    }
    let offset = rotate(&first.position_mm);
    let translation_mm = std::array::from_fn(|i| anchor_position[i] - offset[i]);
    if metadata.footprint.bridge_center_gap
        && (quarter_turns % 2 != 0 || translation_mm[2].abs() > TOLERANCE_MM)
    {
        return Err("DIP packages must bridge the center gap, aligned with the board.".into());
    }
    let mut contacts = Vec::with_capacity(metadata.pins.len());
    for pin in metadata.pins {
        let relative = rotate(&pin.position_mm);
        let contact = board_definition
            .contacts
            .iter()
            .find(|contact| {
                (0..3).all(|i| {
                    (contact.position_mm[i] - (relative[i] + translation_mm[i])).abs()
                        <= TOLERANCE_MM
                })
            })
            .ok_or_else(|| format!("Terminal {} does not fit a board contact.", pin.id))?;
        contacts.push(ContactBinding {
            terminal: pin.id,
            contact: contact.id.clone(),
        });
    }
    commit_mount(
        document,
        Transform {
            translation_mm,
            rotation_xyzw: [
                0.0,
                half_yaw(quarter_turns).sin(),
                0.0,
                half_yaw(quarter_turns).cos(),
            ],
            scale: [1.0; 3],
        },
        BoardMount {
            instance,
            board,
            mode: MountMode::Rigid,
            contacts,
            leads: None,
            routing_template: None,
        },
        None,
    )
}

fn half_yaw(quarter_turns: u8) -> f64 {
    f64::from(quarter_turns) * std::f64::consts::FRAC_PI_4
}

fn mount_flexible(
    document: &mut AuthoredAssembly,
    library: &AuthoredLibrary,
    library_revision: &Digest,
    board_definition: &cirnet_project_manager::format::engineering::BoardDefinition,
    instance: Id,
    board: Id,
    profile_id: Id,
    profile_revision: Id,
    transform: Transform,
    routes: [FlexibleRoute; 2],
) -> Result<(), String> {
    let part = physical_part(document, &instance)?;
    if &part.component.library.library.sha256 != library_revision
        || part.component.library.version != library.library.version
    {
        return Err("The physical part selects a different library revision.".into());
    }
    let profile = library
        .mechanics
        .iter()
        .flatten()
        .find(|profile| {
            profile.id == profile_id
                && profile.revision == profile_revision
                && profile.component == part.component.component
                && profile.component_revision == part.component.revision
                && profile.variant == part.component.variant
                && profile.package == part.package
                && profile.package_revision == part.package_revision
        })
        .ok_or("The exact mechanical profile is unavailable.")?;
    if profile.exits.len() != routes.len()
        || routes[0].contact == routes[1].contact
        || routes[0].terminal == routes[1].terminal
        || transform.scale != [1.0; 3]
    {
        return Err("Flexible mounting requires distinct package terminals and contacts.".into());
    }
    let mut contacts = Vec::with_capacity(routes.len());
    let mut leads = Vec::with_capacity(routes.len());
    for route in routes {
        let contact = board_definition
            .contacts
            .iter()
            .find(|item| item.id == route.contact)
            .ok_or("Choose an existing breadboard contact.")?;
        if !profile
            .exits
            .iter()
            .any(|exit| exit.terminal == route.terminal)
            || profile
                .max_controls
                .is_some_and(|limit| route.control_points_mm.len() > limit as usize)
            || route
                .control_points_mm
                .iter()
                .any(|point| point[1] < contact.position_mm[1] - 0.0001)
            || profile.body_lift_mm.is_some_and(|limit| {
                transform.translation_mm[1] - contact.position_mm[1] > limit + 0.0001
            })
            || transform.translation_mm[1] <= contact.position_mm[1]
        {
            return Err("The flexible routing exceeds the selected mechanical profile.".into());
        }
        contacts.push(ContactBinding {
            terminal: route.terminal.clone(),
            contact: route.contact,
        });
        leads.push(FlexibleLead {
            terminal: route.terminal,
            control_points_mm: route.control_points_mm,
        });
    }
    commit_mount(
        document,
        transform,
        BoardMount {
            instance,
            board,
            mode: MountMode::Flexible,
            contacts,
            leads: Some(leads),
            routing_template: None,
        },
        Some((
            profile_id,
            profile_revision,
            profile.geometry_revision.clone(),
        )),
    )
}

fn commit_mount(
    document: &mut AuthoredAssembly,
    transform: Transform,
    mount: BoardMount,
    profile: Option<(Id, Id, Id)>,
) -> Result<(), String> {
    let placement = document
        .assembly
        .instances
        .iter_mut()
        .find(|placement| placement.id == mount.instance)
        .ok_or("The physical instance is no longer placed.")?;
    placement.parent = Some(mount.board.clone());
    placement.transform = transform;
    let part = document
        .parts
        .iter_mut()
        .flatten()
        .find(|part| part.instance == mount.instance)
        .ok_or("The physical instance is no longer placed.")?;
    (part.profile, part.profile_revision, part.geometry_revision) = match profile {
        Some((id, revision, geometry)) => (Some(id), Some(revision), Some(geometry)),
        None => (None, None, None),
    };
    let mounts = document.mounts.get_or_insert_with(Vec::new);
    mounts.retain(|current| current.instance != mount.instance);
    mounts.push(mount);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nested_flexible_edit_accepts_fractional_pose_and_lead_controls() {
        let edit = serde_json::from_str::<Placement>(r#"{
            "kind":"flexible_mount","instance":"R","board":"board","profile":"resistor.axial","profile_revision":"r2",
            "transform":{"translation_mm":[1.25,10.75,3],"rotation_xyzw":[0,0.7071067811865475,0,0.7071067811865476],"scale":[1,1,1]},
            "routes":[{"terminal":"A","contact":"contact-a","control_points_mm":[[1.25,7.25,3]]},
                      {"terminal":"B","contact":"contact-b","control_points_mm":[]}]
        }"#).unwrap();
        assert!(matches!(edit, Placement::FlexibleMount { .. }));
    }
}
