use cirnet_contracts_format_projection::ASSEMBLY_PHYSICAL_LINKS_EXTENSION;
use cirnet_contracts_native::circuit_graph::{PhysicalEndpoint, PhysicalLink};
use cirnet_project_manager::format::{
    Digest, DocumentEntry,
    engineering::{
        Annotation, Assembly, AssemblyInstance, AuthoredAssembly, AuthoredSchematic,
        ComponentReference, ConnectionPoint, ContactEndpoint, ElectricalUnit, ElectricalValue,
        EngineeringDocument, EngineeringSchema, Id, InitialControl, InitialInput, Jumper, Library,
        LibraryReference, LogicLevel, MemoryInitialization, Net, NetDomain, Orientation,
        PinInstance, PinnedResource, PointKind, Properties, RouteMode, RoutingPoint, Schematic,
        SchematicInstance, SymbolPlacement, Transform, WireSegment,
    },
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

const MAX_MEMORY_BYTES: usize = 256;
const REQUESTED_CURRENT_LIMIT: &str = "cirnet.requested-current-limit-ampere";
const BENCH_INSTRUMENT: &str = "cirnet.bench-instrument";
const BOARD_ANNOTATION: &str = "cirnet.board-annotation";

#[derive(Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct BoardAnnotation {
    version: u32,
    text: String,
    font_size_mm: serde_json::Number,
    text_color: String,
    background_color: String,
    padding_mm: serde_json::Number,
}

impl BoardAnnotation {
    fn checked_value(self) -> Result<Value, String> {
        let color = |value: &str| {
            value.len() == 7
                && value.starts_with('#')
                && value.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
        };
        if self.version != 1
            || self.text.chars().count() > 256
            || self.text.split('\n').count() > 4
            || self
                .text
                .chars()
                .any(|character| character != '\n' && character.is_control())
            || !self
                .font_size_mm
                .as_f64()
                .is_some_and(|size| (2.0..=6.0).contains(&size))
            || self.padding_mm.as_f64() != Some(1.)
            || !color(&self.text_color)
            || !color(&self.background_color)
        {
            return Err(
                "Use plain text, supported annotation dimensions and six-digit colors.".into(),
            );
        }
        serde_json::to_value(self).map_err(|error| error.to_string())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub(crate) enum BenchInstrument {
    Oscilloscope,
    Generator,
}

impl BenchInstrument {
    fn visual(self) -> (&'static str, &'static str) {
        match self {
            Self::Oscilloscope => ("OSCILLOSCOPE", "Oscilloscope"),
            Self::Generator => ("GENERATOR", "Function Generator"),
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct JumperRoute {
    mode: RouteMode,
    points: Vec<RoutingPoint>,
    color_rgb: [u32; 3],
    layer: Option<u32>,
    frame: Option<Id>,
    diameter_mm: Option<serde_json::Number>,
    height_mm: Option<serde_json::Number>,
}

impl JumperRoute {
    fn apply(self, jumper: &mut Jumper) {
        jumper.mode = Some(self.mode);
        jumper.points = Some(self.points);
        jumper.color_rgb = Some(self.color_rgb);
        jumper.layer = self.layer;
        jumper.frame = self.frame;
        if let Some(diameter) = self.diameter_mm.and_then(|value| value.as_f64()) {
            jumper.diameter_mm = Some(diameter);
        }
        if let Some(height) = self.height_mm.and_then(|value| value.as_f64()) {
            jumper.height_mm = Some(height);
        }
    }
}

pub(crate) fn add_physical_link(
    document: &mut EngineeringDocument,
    link: PhysicalLink,
    route: Option<JumperRoute>,
    replace_jumper: Option<Id>,
) -> Result<(), String> {
    if let (
        PhysicalEndpoint::Contact {
            board: start_board,
            contact: start_contact,
        },
        PhysicalEndpoint::Contact {
            board: end_board,
            contact: end_contact,
        },
    ) = (&link.start, &link.end)
    {
        let EngineeringDocument::AuthoredAssembly(authored) = document else {
            return Err("Board jumpers require an assembly 1.1 resource.".into());
        };
        let endpoint = |board: &str, contact: &str| -> Result<ContactEndpoint, String> {
            Ok(ContactEndpoint {
                board: Id::new(board).map_err(|error| error.to_string())?,
                contact: Id::new(contact).map_err(|error| error.to_string())?,
            })
        };
        let start = endpoint(start_board, start_contact)?;
        let end = endpoint(end_board, end_contact)?;
        let jumpers = authored.jumpers.get_or_insert_with(Vec::new);
        if let Some(id) = replace_jumper {
            let jumper = jumpers
                .iter_mut()
                .find(|jumper| jumper.id == id)
                .ok_or("Assembly jumper unavailable.")?;
            jumper.start = start;
            jumper.end = end;
            if let Some(route) = route {
                route.apply(jumper);
            }
            return Ok(());
        }
        let mut jumper = Jumper {
            id: Id::new(link.id).map_err(|error| error.to_string())?,
            start,
            end,
            mode: None,
            points: None,
            color_rgb: None,
            diameter_mm: None,
            layer: None,
            height_mm: None,
            frame: None,
            extensions: None,
        };
        if let Some(route) = route {
            route.apply(&mut jumper);
        }
        jumpers.push(jumper);
        return Ok(());
    }
    if route.is_some() || replace_jumper.is_some() {
        return Err("A jumper route requires two board contacts.".into());
    }
    let assembly = match document {
        EngineeringDocument::Assembly(assembly) => assembly,
        EngineeringDocument::AuthoredAssembly(authored) => &mut authored.assembly,
        _ => return Err("Physical links require an assembly resource.".into()),
    };
    update_physical_links(assembly, |links| links.push(link))
}

fn update_physical_links(
    assembly: &mut Assembly,
    update: impl FnOnce(&mut Vec<PhysicalLink>),
) -> Result<(), String> {
    let mut values = assembly
        .extensions
        .as_ref()
        .map(|properties| properties.values().clone())
        .unwrap_or_default();
    let mut links = values
        .remove(ASSEMBLY_PHYSICAL_LINKS_EXTENSION)
        .map(serde_json::from_value::<Vec<PhysicalLink>>)
        .transpose()
        .map_err(|error| error.to_string())?
        .unwrap_or_default();
    update(&mut links);
    if !links.is_empty() {
        let encoded = serde_json::to_value(links).map_err(|error| error.to_string())?;
        values.insert(ASSEMBLY_PHYSICAL_LINKS_EXTENSION.into(), encoded);
    }
    assembly.extensions = (!values.is_empty())
        .then(|| Properties::new(values))
        .transpose()
        .map_err(|error| error.to_string())?;
    Ok(())
}

pub(crate) fn remap_physical_ports<'a>(
    assembly: &mut Assembly,
    instance: &Id,
    map: impl Fn(&str) -> Option<&'a str>,
) -> Result<(), String> {
    let Some(properties) = &assembly.extensions else {
        return Ok(());
    };
    let Some(source) = properties.values().get(ASSEMBLY_PHYSICAL_LINKS_EXTENSION) else {
        return Ok(());
    };
    let mut links = serde_json::from_value::<Vec<PhysicalLink>>(source.clone())
        .map_err(|error| error.to_string())?;
    let mut changed = false;
    for link in &mut links {
        for endpoint in [&mut link.start, &mut link.end] {
            if let PhysicalEndpoint::Port {
                instance: owner,
                port,
            } = endpoint
                && owner == instance.as_str()
            {
                *port = map(port)
                    .ok_or("Unknown physical port on the original capacitor.")?
                    .into();
                changed = true;
            }
        }
    }
    if changed {
        let mut values = properties.values().clone();
        values.insert(
            ASSEMBLY_PHYSICAL_LINKS_EXTENSION.into(),
            serde_json::to_value(links).map_err(|error| error.to_string())?,
        );
        assembly.extensions = Some(Properties::new(values).map_err(|error| error.to_string())?);
    }
    Ok(())
}

fn remove_assembly_instance(
    document: &mut EngineeringDocument,
    instance: &Id,
) -> Result<(), String> {
    match document {
        EngineeringDocument::Assembly(assembly) => {
            remove_placement(assembly, instance, false).map(|_| ())
        }
        EngineeringDocument::AuthoredAssembly(authored) => {
            let removed_board = authored
                .boards
                .iter()
                .flatten()
                .any(|board| board.instance == *instance);
            let removed = remove_placement(&mut authored.assembly, instance, removed_board)?;
            if let Some(parts) = &mut authored.parts {
                parts.retain(|part| part.instance != *instance);
            }
            if let Some(mounts) = &mut authored.mounts {
                mounts.retain(|mount| mount.instance != *instance && mount.board != *instance);
            }
            if let Some(boards) = &mut authored.boards {
                boards.retain(|board| board.instance != *instance);
            }
            if let Some(wires) = &mut authored.jumpers {
                wires.retain(|wire| wire.start.board != *instance && wire.end.board != *instance);
                let matrix = removed
                    .transform
                    .affine()
                    .map_err(|failure| failure.to_string())?;
                for wire in wires {
                    if wire.frame.as_ref() == Some(instance) {
                        wire.frame = removed.parent.clone();
                    }
                    for point in wire.points.iter_mut().flatten() {
                        if point.frame.as_ref() == Some(instance) {
                            point.position_mm = transform_point(&matrix, point.position_mm);
                            point.frame = removed.parent.clone();
                        }
                    }
                }
            }
            Ok(())
        }
        _ => Err("This edit requires a native assembly.".into()),
    }
}

fn remove_placement(
    assembly: &mut Assembly,
    instance: &Id,
    detach: bool,
) -> Result<AssemblyInstance, String> {
    let index = assembly
        .instances
        .iter()
        .position(|part| part.id == *instance)
        .ok_or("Assembly instance unavailable.")?;
    let removed = &assembly.instances[index];
    let children: Vec<_> = assembly
        .instances
        .iter()
        .enumerate()
        .filter(|(_, part)| part.parent.as_ref() == Some(instance))
        .collect();
    let mut detached = Vec::with_capacity(children.len());
    let new_parent = removed.parent.clone();
    if !children.is_empty() {
        if !detach || constrained_placements(assembly).contains(instance) {
            return Err("Move or remove the placements that depend on this frame first.".into());
        }
        let [scale_x, scale_y, scale_z] = removed.transform.scale;
        if scale_x != scale_y || scale_x != scale_z {
            return Err(
                "A nonuniform board scale cannot preserve the poses of detached placements.".into(),
            );
        }
        let matrix = removed
            .transform
            .affine()
            .map_err(|failure| failure.to_string())?;
        for (child_index, child) in children {
            let [x, y, z, w] = removed.transform.rotation_xyzw;
            let [a, b, c, d] = child.transform.rotation_xyzw;
            let rotation = [
                w * a + x * d + y * c - z * b,
                w * b - x * c + y * d + z * a,
                w * c + x * b - y * a + z * d,
                w * d - x * a - y * b - z * c,
            ];
            let length = rotation
                .iter()
                .map(|value| value * value)
                .sum::<f64>()
                .sqrt();
            let pose = Transform {
                translation_mm: transform_point(&matrix, child.transform.translation_mm),
                rotation_xyzw: rotation.map(|value| value / length),
                scale: child.transform.scale.map(|value| value * scale_x),
            };
            pose.affine().map_err(|failure| failure.to_string())?;
            detached.push((child_index, pose));
        }
    }
    let attached = |endpoint: &PhysicalEndpoint| match endpoint {
        PhysicalEndpoint::Port {
            instance: owner, ..
        }
        | PhysicalEndpoint::Contact { board: owner, .. } => owner == instance.as_str(),
    };
    update_physical_links(assembly, |links| {
        links.retain(|link| !attached(&link.start) && !attached(&link.end))
    })?;
    for (child_index, pose) in detached {
        let child = &mut assembly.instances[child_index];
        child.parent = new_parent.clone();
        child.transform = pose;
    }
    Ok(assembly.instances.remove(index))
}

fn transform_point(matrix: &[[f64; 4]; 4], point: [f64; 3]) -> [f64; 3] {
    std::array::from_fn(|row| {
        (0..3).map(|col| matrix[row][col] * point[col]).sum::<f64>() + matrix[row][3]
    })
}

fn local_offset(matrix: &[[f64; 4]; 4], delta: [f64; 3]) -> Result<[f64; 3], String> {
    let columns = [0, 1, 2].map(|column| [matrix[0][column], matrix[1][column], matrix[2][column]]);
    let cross =
        |[a, b, c]: [f64; 3], [x, y, z]: [f64; 3]| [b * z - c * y, c * x - a * z, a * y - b * x];
    let dot = |a: [f64; 3], b: [f64; 3]| a.into_iter().zip(b).map(|(a, b)| a * b).sum::<f64>();
    let dual = [
        cross(columns[1], columns[2]),
        cross(columns[2], columns[0]),
        cross(columns[0], columns[1]),
    ];
    let determinant = dot(columns[0], dual[0]);
    if determinant == 0. || !determinant.is_finite() {
        return Err("The parent frame cannot be inverted.".into());
    }
    Ok(dual.map(|axis| dot(axis, delta) / determinant))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct AssemblyInstanceCopy {
    source: Id,
    instance: Id,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct AssemblyLinkCopy {
    link: PhysicalLink,
    route: Option<JumperRoute>,
}

fn copy_assembly_selection(
    document: &mut EngineeringDocument,
    instances: Vec<AssemblyInstanceCopy>,
    links: Vec<AssemblyLinkCopy>,
    delta_mm: [f64; 3],
) -> Result<(), String> {
    if instances.is_empty() && links.is_empty() {
        return Err("Select assembly placements or links to copy.".into());
    }
    let mut candidate = document.clone();
    let assembly = match &mut candidate {
        EngineeringDocument::Assembly(assembly) => assembly,
        EngineeringDocument::AuthoredAssembly(authored) => &mut authored.assembly,
        _ => return Err("Selection copying requires a native assembly.".into()),
    };
    let mapped: HashMap<_, _> = instances
        .iter()
        .map(|row| (&row.source, &row.instance))
        .collect();
    let target_ids: HashSet<_> = instances.iter().map(|row| &row.instance).collect();
    if mapped.len() != instances.len()
        || target_ids.len() != instances.len()
        || assembly
            .instances
            .iter()
            .any(|row| target_ids.contains(&row.id))
    {
        return Err("Copy requires distinct source and new instance IDs.".into());
    }
    let mut copies = Vec::with_capacity(instances.len());
    let mut world = None;
    for row in &instances {
        let mut placement = assembly
            .instances
            .iter()
            .find(|item| item.id == row.source)
            .ok_or("Copied assembly instance unavailable.")?
            .clone();
        placement.id = row.instance.clone();
        let offset = if let Some(parent) = &placement.parent {
            if let Some(copy_parent) = mapped.get(parent) {
                placement.parent = Some((*copy_parent).clone());
                [0.; 3]
            } else if placement
                .extensions
                .as_ref()
                .is_some_and(|properties| properties.values().contains_key(BOARD_ANNOTATION))
            {
                if world.is_none() {
                    world = Some(
                        assembly
                            .world_transforms(None)
                            .map_err(|failure| failure.to_string())?,
                    );
                }
                let parent_pose = world
                    .as_ref()
                    .and_then(|poses| poses.get(parent))
                    .ok_or("Annotation parent frame unavailable.")?;
                local_offset(parent_pose, delta_mm)?
            } else {
                return Err("Copy the parent frame with its selected child.".into());
            }
        } else {
            delta_mm
        };
        for (coordinate, delta) in placement.transform.translation_mm.iter_mut().zip(offset) {
            *coordinate += delta;
        }
        copies.push(placement);
    }
    assembly.instances.extend(copies);
    if let EngineeringDocument::AuthoredAssembly(authored) = &mut candidate {
        if let Some(rows) = &mut authored.boards {
            let copies = rows
                .iter()
                .filter_map(|row| {
                    let mut copy = row.clone();
                    copy.instance = (*mapped.get(&row.instance)?).clone();
                    Some(copy)
                })
                .collect::<Vec<_>>();
            rows.extend(copies);
        }
        if let Some(rows) = &mut authored.parts {
            let copies = rows
                .iter()
                .filter_map(|row| {
                    let mut copy = row.clone();
                    copy.instance = (*mapped.get(&row.instance)?).clone();
                    Some(copy)
                })
                .collect::<Vec<_>>();
            rows.extend(copies);
        }
        if let Some(rows) = &mut authored.mounts {
            let copies = rows
                .iter()
                .filter_map(|row| {
                    let mut copy = row.clone();
                    copy.instance = (*mapped.get(&row.instance)?).clone();
                    copy.board = (*mapped.get(&row.board)?).clone();
                    Some(copy)
                })
                .collect::<Vec<_>>();
            rows.extend(copies);
        }
    }
    for AssemblyLinkCopy { link, route } in links {
        add_physical_link(&mut candidate, link, route, None)?;
    }
    candidate.validate().map_err(|error| error.to_string())?;
    *document = candidate;
    Ok(())
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum DesignEdit {
    PlaceComponent {
        placement: ComponentPlacement,
    },
    RemoveComponent {
        instance: Id,
    },
    RemoveAssemblyInstance {
        instance: Id,
    },
    PlaceBenchInstrument {
        instance: Id,
        instrument: BenchInstrument,
        #[serde(deserialize_with = "crate::assembly::coordinates")]
        translation_mm: [f64; 3],
    },
    PlaceBoardAnnotation {
        instance: Id,
        board: Id,
        #[serde(deserialize_with = "crate::assembly::coordinates")]
        translation_mm: [f64; 3],
        properties: BoardAnnotation,
    },
    SetBoardAnnotation {
        instance: Id,
        properties: BoardAnnotation,
    },
    RemovePhysicalLink {
        link: Id,
    },
    EditJumperRoute {
        jumper: Id,
        route: JumperRoute,
    },
    ReorderJumpers {
        jumpers: Vec<Id>,
    },
    MoveSymbol {
        instance: Id,
        placement: Id,
        delta_nm: [i64; 2],
    },
    ConnectPoints {
        start: Id,
        end: Id,
        wire: Id,
    },
    SetAnnotation {
        id: Id,
        sheet: Id,
        position_nm: [i64; 2],
        text: String,
    },
    RemoveAnnotation {
        id: Id,
    },
    MoveInstance {
        instance: Id,
        #[serde(deserialize_with = "crate::assembly::coordinates")]
        delta_mm: [f64; 3],
    },
    MoveInstances {
        instances: Vec<Id>,
        #[serde(deserialize_with = "crate::assembly::coordinates")]
        delta_mm: [f64; 3],
    },
    RemoveAssemblySelection {
        instances: Vec<Id>,
        jumpers: Vec<Id>,
    },
    CopyAssemblySelection {
        instances: Vec<AssemblyInstanceCopy>,
        links: Vec<AssemblyLinkCopy>,
        schematic: Option<Id>,
        #[serde(deserialize_with = "crate::assembly::coordinates")]
        delta_mm: [f64; 3],
    },
    RotateInstance {
        instance: Id,
        #[serde(deserialize_with = "crate::assembly::coordinates")]
        rotation_xyzw: [f64; 4],
    },
    ReleaseMount {
        instance: Id,
        #[serde(deserialize_with = "crate::assembly::coordinates")]
        translation_mm: [f64; 3],
        #[serde(deserialize_with = "crate::assembly::coordinates")]
        rotation_xyzw: [f64; 4],
        #[serde(deserialize_with = "crate::assembly::coordinates")]
        scale: [f64; 3],
    },
    SetMemoryBytes {
        instance: Id,
        slot: Id,
        bytes: Vec<u8>,
    },
    SetInitialInput {
        instance: Id,
        pin: Id,
        value: Option<LogicLevel>,
    },
    SetInitialControl {
        instance: Id,
        control: Id,
        value: Option<String>,
    },
    SetComponentParameter {
        instance: Id,
        parameter: Id,
        value: String,
        unit: ElectricalUnit,
    },
    SetRequestedCurrentLimit {
        instance: Id,
        ampere: String,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ComponentPlacement {
    pub library: Id,
    component: Id,
    revision: Id,
    variant: Id,
    instance: Id,
    reference: String,
    sheet: Id,
    position_nm: [i64; 2],
}

pub(crate) fn library(document: &EngineeringDocument) -> Option<&Library> {
    match document {
        EngineeringDocument::Library(library) => Some(library),
        EngineeringDocument::AuthoredLibrary(authored) => Some(&authored.library),
        _ => None,
    }
}

pub(crate) fn place_component(
    document: &mut EngineeringDocument,
    catalog: &EngineeringDocument,
    library_revision: &Digest,
    placement: ComponentPlacement,
) -> Result<(), String> {
    let schematic = match document {
        EngineeringDocument::Schematic(schematic) => schematic,
        EngineeringDocument::AuthoredSchematic(authored) => &mut authored.schematic,
        _ => return Err("Components require a native schematic.".into()),
    };
    let catalog = library(catalog).ok_or("Choose a native engineering library.")?;
    let component = catalog
        .components
        .iter()
        .find(|row| row.id == placement.component && row.revision == placement.revision)
        .ok_or("The selected component revision is unavailable.")?;
    let variant = component
        .variants
        .iter()
        .find(|row| row.id == placement.variant)
        .ok_or("The selected component variant is unavailable.")?;
    if variant.units.is_empty() {
        return Err("The selected variant has no schematic symbol.".into());
    }
    if !schematic
        .sheets
        .iter()
        .any(|sheet| sheet.id == placement.sheet)
        || schematic
            .instances
            .iter()
            .any(|row| row.id == placement.instance || row.reference == placement.reference)
    {
        return Err("Choose an existing sheet and a unique component identity.".into());
    }
    let mut units = Vec::with_capacity(variant.units.len());
    let mut points = Vec::new();
    for (unit_index, binding) in variant.units.iter().enumerate() {
        let unit = catalog
            .symbols
            .iter()
            .find(|symbol| symbol.id == binding.symbol)
            .and_then(|symbol| symbol.units.iter().find(|unit| unit.id == binding.unit))
            .ok_or("The component symbol unit is unavailable.")?;
        let id = Id::new(format!("unit-{unit_index}")).map_err(|error| error.to_string())?;
        let mut position_nm = placement.position_nm;
        let offset = i64::try_from(unit_index)
            .ok()
            .and_then(|index| index.checked_mul(5000))
            .ok_or("The symbol position exceeds the coordinate range.")?;
        translate_nm(&mut position_nm, [offset, 0])?;
        for (pin_index, binding) in binding.pins.iter().enumerate() {
            let pin = unit
                .pins
                .iter()
                .find(|pin| pin.id == binding.symbol_pin)
                .ok_or("A component symbol pin is unavailable.")?;
            let mut pin_position = position_nm;
            translate_nm(&mut pin_position, pin.at_nm)?;
            let pin_key =
                Digest::of(format!("{}:{unit_index}:{pin_index}", placement.instance).as_bytes());
            points.push(ConnectionPoint {
                id: Id::new(format!("pin-{pin_key}")).map_err(|error| error.to_string())?,
                sheet: placement.sheet.clone(),
                position_nm: pin_position,
                kind: PointKind::Pin,
                pin: Some(PinInstance {
                    instance: placement.instance.clone(),
                    placement: id.clone(),
                    symbol_pin: binding.symbol_pin.clone(),
                    logical_pin: binding.logical_pin.clone(),
                }),
            });
        }
        units.push(SymbolPlacement {
            id,
            sheet: placement.sheet.clone(),
            symbol: binding.symbol.clone(),
            unit: binding.unit.clone(),
            position_nm,
            orientation: Orientation::Deg0,
            mirrored: None,
            extensions: None,
        });
    }
    schematic.points.extend(points);
    schematic.instances.push(SchematicInstance {
        id: placement.instance,
        reference: placement.reference,
        units,
        parameters: None,
        extensions: None,
        component: ComponentReference {
            component: component.id.clone(),
            revision: component.revision.clone(),
            variant: variant.id.clone(),
            library: LibraryReference {
                library: PinnedResource {
                    resource: placement.library,
                    sha256: library_revision.clone(),
                },
                version: catalog.version.clone(),
            },
        },
    });
    Ok(())
}

impl DesignEdit {
    pub(crate) fn apply(self, document: &mut EngineeringDocument) -> Result<(), String> {
        if let Self::CopyAssemblySelection {
            instances,
            links,
            delta_mm,
            ..
        } = self
        {
            return copy_assembly_selection(document, instances, links, delta_mm);
        }
        if let Self::PlaceBoardAnnotation {
            instance,
            board,
            translation_mm,
            properties,
        } = self
        {
            let EngineeringDocument::AuthoredAssembly(authored) = document else {
                return Err("Board annotations require a native authored assembly.".into());
            };
            if !authored
                .boards
                .iter()
                .flatten()
                .any(|row| row.instance == board)
            {
                return Err("Choose a declared assembly board.".into());
            }
            if authored
                .assembly
                .instances
                .iter()
                .any(|row| row.id == instance)
            {
                return Err("Assembly instance already exists.".into());
            }
            let extensions = Properties::new(
                [(BOARD_ANNOTATION.to_owned(), properties.checked_value()?)]
                    .into_iter()
                    .collect(),
            )
            .map_err(|error| error.to_string())?;
            authored.assembly.instances.push(AssemblyInstance {
                id: instance,
                name: Some("Board annotation".to_owned()),
                parent: Some(board),
                model: None,
                component: None,
                schematic: None,
                anchors: None,
                transform: Transform {
                    translation_mm,
                    rotation_xyzw: [0., 0., 0., 1.],
                    scale: [1.; 3],
                },
                extensions: Some(extensions),
            });
            return Ok(());
        }
        if let Self::SetBoardAnnotation {
            instance,
            properties,
        } = self
        {
            let EngineeringDocument::AuthoredAssembly(authored) = document else {
                return Err("Board annotations require a native authored assembly.".into());
            };
            let row = authored
                .assembly
                .instances
                .iter_mut()
                .find(|row| row.id == instance)
                .ok_or("Board annotation unavailable.")?;
            let mut values = row
                .extensions
                .as_ref()
                .map(|value| value.values().clone())
                .ok_or("Board annotation unavailable.")?;
            if !values.contains_key(BOARD_ANNOTATION) {
                return Err("Board annotation unavailable.".into());
            }
            values.insert(BOARD_ANNOTATION.to_owned(), properties.checked_value()?);
            row.extensions = Some(Properties::new(values).map_err(|error| error.to_string())?);
            return Ok(());
        }
        if let Self::ReorderJumpers { jumpers } = self {
            let EngineeringDocument::AuthoredAssembly(authored) = document else {
                return Err("Jumper ordering requires a native authored assembly.".into());
            };
            let saved = authored
                .jumpers
                .as_mut()
                .ok_or("Assembly jumpers unavailable.")?;
            let mut edited = HashSet::new();
            for (layer, id) in jumpers.into_iter().enumerate() {
                if !edited.insert(id.clone()) {
                    return Err("Each reordered jumper must appear once.".into());
                }
                let jumper = saved
                    .iter_mut()
                    .find(|item| item.id == id)
                    .ok_or("Assembly jumper unavailable.")?;
                jumper.layer = Some(u32::try_from(layer).map_err(|_| "Too many jumper layers.")?);
            }
            return Ok(());
        }
        if let Self::PlaceBenchInstrument {
            instance,
            instrument,
            translation_mm,
        } = self
        {
            let assembly = match document {
                EngineeringDocument::Assembly(assembly) => assembly,
                EngineeringDocument::AuthoredAssembly(authored) => &mut authored.assembly,
                _ => return Err("Bench instrument models require a native assembly.".into()),
            };
            if assembly.instances.iter().any(|part| part.id == instance) {
                return Err("Assembly instance already exists.".into());
            }
            let (visual, name) = instrument.visual();
            let extensions = Properties::new(
                [(BENCH_INSTRUMENT.to_owned(), json!(visual))]
                    .into_iter()
                    .collect(),
            )
            .map_err(|error| error.to_string())?;
            assembly.instances.push(AssemblyInstance {
                id: instance,
                name: Some(name.to_owned()),
                parent: None,
                model: None,
                component: None,
                schematic: None,
                anchors: None,
                transform: Transform {
                    translation_mm,
                    rotation_xyzw: [0., 0., 0., 1.],
                    scale: [1.; 3],
                },
                extensions: Some(extensions),
            });
            return Ok(());
        }
        if let Self::RemoveAnnotation { ref id } = self {
            if let EngineeringDocument::AuthoredSchematic(authored) = document {
                if let Some(styles) = &mut authored.annotation_styles {
                    styles.retain(|style| style.annotation != *id);
                }
            }
        }
        if let Self::MoveInstances {
            instances,
            delta_mm,
        } = self
        {
            let unique = instances.into_iter().collect::<HashSet<_>>();
            if unique.is_empty() {
                return Err("Select assembly placements to move.".into());
            }
            let assembly = match document {
                EngineeringDocument::Assembly(assembly) => &*assembly,
                EngineeringDocument::AuthoredAssembly(authored) => &authored.assembly,
                _ => return Err("Selection movement requires a native assembly.".into()),
            };
            let mut roots = Vec::with_capacity(unique.len());
            for instance in &unique {
                let placement = assembly
                    .instances
                    .iter()
                    .find(|part| &part.id == instance)
                    .ok_or("Assembly instance unavailable.")?;
                if !board_annotation(placement)
                    || placement
                        .parent
                        .as_ref()
                        .is_none_or(|parent| !unique.contains(parent))
                {
                    roots.push(instance.clone());
                }
            }
            for instance in roots {
                Self::MoveInstance { instance, delta_mm }.apply(document)?;
            }
            return Ok(());
        }
        if let Self::RemoveAssemblySelection { instances, jumpers } = self {
            let assembly = match document {
                EngineeringDocument::Assembly(assembly) => &*assembly,
                EngineeringDocument::AuthoredAssembly(authored) => &authored.assembly,
                _ => return Err("Selection removal requires a native assembly.".into()),
            };
            let selected = instances.into_iter().collect::<HashSet<_>>();
            let mut pending: Vec<_> = assembly
                .instances
                .iter()
                .filter(|part| selected.contains(&part.id))
                .map(|part| (part.id.clone(), part.parent.clone()))
                .collect();
            if pending.len() != selected.len() {
                return Err("Assembly instance unavailable.".into());
            }
            while !pending.is_empty() {
                let index = pending
                    .iter()
                    .position(|(id, _)| {
                        !pending
                            .iter()
                            .any(|(_, parent)| parent.as_ref() == Some(id))
                    })
                    .ok_or("Assembly selection contains a parent cycle.")?;
                let (id, _) = pending.remove(index);
                remove_assembly_instance(document, &id)?;
            }
            for link in jumpers {
                Self::RemovePhysicalLink { link }.apply(document)?;
            }
            return Ok(());
        }
        if let Self::ReleaseMount {
            instance,
            translation_mm,
            rotation_xyzw,
            scale,
        } = self
        {
            let EngineeringDocument::AuthoredAssembly(authored) = document else {
                return Err("Releasing a mount requires a native authored assembly.".into());
            };
            if constrained_placements(&authored.assembly).contains(&instance) {
                return Err("Release the assembly constraints first.".into());
            }
            let mounts = authored
                .mounts
                .as_mut()
                .ok_or("Assembly mount unavailable.")?;
            let index = mounts
                .iter()
                .position(|mount| mount.instance == instance)
                .ok_or("Assembly mount unavailable.")?;
            let placement = authored
                .assembly
                .instances
                .iter_mut()
                .find(|part| part.id == instance)
                .ok_or("Assembly instance unavailable.")?;
            placement.parent = None;
            placement.transform.translation_mm = translation_mm;
            placement.transform.rotation_xyzw = rotation_xyzw;
            placement.transform.scale = scale;
            mounts.remove(index);
            return Ok(());
        }
        if let Self::EditJumperRoute { jumper, route } = self {
            let EngineeringDocument::AuthoredAssembly(authored) = document else {
                return Err("Jumper routes require a native authored assembly.".into());
            };
            let saved = authored
                .jumpers
                .iter_mut()
                .flatten()
                .find(|item| item.id == jumper)
                .ok_or("Assembly jumper unavailable.")?;
            route.apply(saved);
            return Ok(());
        }
        if let Self::RemovePhysicalLink { link } = self {
            let assembly = match document {
                EngineeringDocument::Assembly(assembly) => assembly,
                EngineeringDocument::AuthoredAssembly(authored) => {
                    if let Some(jumpers) = &mut authored.jumpers {
                        jumpers.retain(|jumper| jumper.id != link);
                    }
                    &mut authored.assembly
                }
                _ => return Err("Physical links require a native assembly.".into()),
            };
            return update_physical_links(assembly, |links| {
                links.retain(|item| item.id != link.as_str())
            });
        }
        if let Self::RemoveAssemblyInstance { instance } = self {
            return remove_assembly_instance(document, &instance);
        }
        if let Self::RemoveComponent { instance } = self {
            return match document {
                EngineeringDocument::Schematic(schematic) => {
                    remove_component(schematic, None, &instance)
                }
                EngineeringDocument::AuthoredSchematic(authored) => {
                    remove_component(
                        &mut authored.schematic,
                        authored.net_domains.as_mut(),
                        &instance,
                    )?;
                    if let Some(memory) = &mut authored.memory {
                        memory.retain(|row| row.instance != instance);
                    }
                    if let Some(inputs) = &mut authored.initial_inputs {
                        inputs.retain(|row| row.instance != instance);
                    }
                    if let Some(controls) = &mut authored.initial_controls {
                        controls.retain(|row| row.instance != instance);
                    }
                    Ok(())
                }
                _ => Err("Components require a native schematic.".into()),
            };
        }
        if let Self::SetMemoryBytes {
            instance,
            slot,
            bytes,
        } = self
        {
            let EngineeringDocument::AuthoredSchematic(schematic) = document else {
                return Err("Memory images require a native schematic 1.1 resource.".into());
            };
            return set_memory_bytes(schematic, instance, slot, bytes);
        }
        if let Self::SetInitialInput {
            instance,
            pin,
            value,
        } = self
        {
            let EngineeringDocument::AuthoredSchematic(schematic) = document else {
                return Err("Initial inputs require a native schematic 1.1.".into());
            };
            let inputs = schematic.initial_inputs.get_or_insert_with(Vec::new);
            inputs.retain(|row| row.instance != instance || row.pin != pin);
            if let Some(value) = value {
                inputs.push(InitialInput {
                    instance,
                    pin,
                    value,
                });
            }
            return Ok(());
        }
        if let Self::SetInitialControl {
            instance,
            control,
            value,
        } = self
        {
            let EngineeringDocument::AuthoredSchematic(schematic) = document else {
                return Err("Initial controls require a native schematic 1.1.".into());
            };
            let controls = schematic.initial_controls.get_or_insert_with(Vec::new);
            controls.retain(|row| row.instance != instance || row.control != control);
            if let Some(value) = value {
                controls.push(InitialControl {
                    instance,
                    control,
                    value,
                });
            }
            return Ok(());
        }
        match document {
            EngineeringDocument::Schematic(schematic) => self.schematic(schematic, None),
            EngineeringDocument::AuthoredSchematic(authored) => {
                self.schematic(&mut authored.schematic, authored.net_domains.as_mut())
            }
            EngineeringDocument::Assembly(assembly) => self.assembly(assembly),
            EngineeringDocument::AuthoredAssembly(authored) => {
                self.assembly(&mut authored.assembly)
            }
            _ => Err("This resource has no graphical editor.".into()),
        }
    }

    fn schematic(
        self,
        schematic: &mut Schematic,
        domains: Option<&mut Vec<NetDomain>>,
    ) -> Result<(), String> {
        match self {
            Self::SetAnnotation {
                id,
                sheet,
                position_nm,
                text,
            } => {
                if text.trim().is_empty()
                    || text.chars().count() > 256
                    || text.lines().count() > 4
                    || text
                        .chars()
                        .any(|character| character != '\n' && character.is_control())
                {
                    return Err(
                        "Enter plain annotation text with up to 256 characters and four lines."
                            .into(),
                    );
                }
                let annotations = schematic.annotations.get_or_insert_with(Vec::new);
                if let Some(existing) = annotations
                    .iter_mut()
                    .find(|annotation| annotation.id == id)
                {
                    *existing = Annotation {
                        id,
                        sheet,
                        position_nm,
                        text,
                    };
                } else {
                    annotations.push(Annotation {
                        id,
                        sheet,
                        position_nm,
                        text,
                    });
                }
                Ok(())
            }
            Self::RemoveAnnotation { id } => {
                if let Some(annotations) = &mut schematic.annotations {
                    annotations.retain(|annotation| annotation.id != id);
                }
                Ok(())
            }
            Self::MoveSymbol {
                instance,
                placement,
                delta_nm,
            } => {
                let unit = schematic
                    .instances
                    .iter_mut()
                    .find(|part| part.id == instance)
                    .and_then(|part| part.units.iter_mut().find(|unit| unit.id == placement))
                    .ok_or_else(|| "Symbol placement unavailable.".to_string())?;
                translate_nm(&mut unit.position_nm, delta_nm)?;
                for point in &mut schematic.points {
                    if point
                        .pin
                        .as_ref()
                        .is_some_and(|pin| pin.instance == instance && pin.placement == placement)
                    {
                        translate_nm(&mut point.position_nm, delta_nm)?;
                    }
                }
                Ok(())
            }
            Self::ConnectPoints { start, end, wire } => {
                connect(schematic, domains, start, end, wire)
            }
            Self::SetComponentParameter {
                instance,
                parameter,
                value,
                unit,
            } => {
                let value: serde_json::Number = serde_json::from_str(&value)
                    .map_err(|_| "Enter a valid decimal parameter value.")?;
                if !value.as_f64().is_some_and(f64::is_finite) {
                    return Err("Enter a finite parameter value.".into());
                }
                let part = schematic
                    .instances
                    .iter_mut()
                    .find(|part| part.id == instance)
                    .ok_or("Component instance unavailable.")?;
                let parameters = part.parameters.get_or_insert_with(Vec::new);
                if let Some(existing) = parameters.iter_mut().find(|row| row.id == parameter) {
                    if existing.unit != unit {
                        return Err(
                            "Parameter unit does not match the existing native assignment.".into(),
                        );
                    }
                    existing.value = value;
                } else {
                    parameters.push(ElectricalValue {
                        id: parameter,
                        value,
                        unit,
                        tolerance_ppm: None,
                    });
                }
                Ok(())
            }
            Self::SetRequestedCurrentLimit { instance, ampere } => {
                let value: serde_json::Number = serde_json::from_str(&ampere)
                    .map_err(|_| "Enter a valid decimal current limit.")?;
                if !value
                    .as_f64()
                    .is_some_and(|amount| (0.0..=5.0).contains(&amount))
                {
                    return Err("Enter a requested current limit between 0 and 5 A.".into());
                }
                let part = schematic
                    .instances
                    .iter_mut()
                    .find(|part| part.id == instance)
                    .ok_or("Component instance unavailable.")?;
                if part.component.component.as_str() != "CIRNET-DC-SUPPLY"
                    || part.component.library.library.resource.as_str() != "cirnet-standard"
                {
                    return Err("Select a supported native DC supply.".into());
                }
                let mut extensions = part
                    .extensions
                    .as_ref()
                    .map(|properties| properties.values().clone())
                    .unwrap_or_default();
                extensions.insert(REQUESTED_CURRENT_LIMIT.into(), Value::Number(value));
                part.extensions =
                    Some(Properties::new(extensions).map_err(|error| error.to_string())?);
                Ok(())
            }
            _ => Err("This edit requires a native assembly.".into()),
        }
    }

    fn assembly(self, assembly: &mut Assembly) -> Result<(), String> {
        let instance = match &self {
            Self::MoveInstance { instance, .. } | Self::RotateInstance { instance, .. } => instance,
            _ => return Err("This edit requires a native schematic.".into()),
        };
        if fixed_placements(assembly).contains(instance) {
            return Err(
                "Only free, unconstrained assembly placements can be transformed here.".into(),
            );
        }
        let index = assembly
            .instances
            .iter()
            .position(|part| &part.id == instance)
            .ok_or("Assembly instance unavailable.")?;
        let offset = match self {
            Self::MoveInstance { delta_mm, .. } => {
                match assembly.instances[index].parent.as_ref() {
                    Some(parent) => local_offset(
                        &assembly
                            .world_transforms(None)
                            .map_err(|error| error.to_string())?[parent],
                        delta_mm,
                    )?,
                    None => delta_mm,
                }
            }
            _ => [0.; 3],
        };
        let placement = &mut assembly.instances[index];
        match self {
            Self::MoveInstance { .. } => {
                for (coordinate, delta) in placement.transform.translation_mm.iter_mut().zip(offset)
                {
                    *coordinate += delta;
                }
            }
            Self::RotateInstance { rotation_xyzw, .. } => {
                if (rotation_xyzw.iter().map(|axis| axis * axis).sum::<f64>() - 1.).abs() > 1e-6 {
                    return Err("Assembly rotation must be a unit quaternion.".into());
                }
                placement.transform.rotation_xyzw = rotation_xyzw;
            }
            _ => unreachable!("the edit has an assembly instance"),
        }
        Ok(())
    }
}

fn remove_component(
    schematic: &mut Schematic,
    domains: Option<&mut Vec<NetDomain>>,
    instance: &Id,
) -> Result<(), String> {
    if !schematic.instances.iter().any(|row| &row.id == instance) {
        return Err("Component instance unavailable.".into());
    }
    let removed: HashSet<_> = schematic
        .points
        .iter()
        .filter(|point| {
            point
                .pin
                .as_ref()
                .is_some_and(|pin| &pin.instance == instance)
        })
        .map(|point| point.id.clone())
        .collect();
    schematic.instances.retain(|row| &row.id != instance);
    schematic
        .points
        .retain(|point| !removed.contains(&point.id));
    schematic
        .wires
        .retain(|wire| !removed.contains(&wire.start) && !removed.contains(&wire.end));
    if let Some(labels) = &mut schematic.labels {
        labels.retain(|label| !removed.contains(&label.point));
    }
    let mut empty = HashSet::new();
    for net in &mut schematic.nets {
        if net.points.iter().any(|point| removed.contains(point)) {
            net.points.retain(|point| !removed.contains(point));
            if net.points.is_empty() {
                empty.insert(net.id.clone());
            }
        }
    }
    schematic.nets.retain(|net| !empty.contains(&net.id));
    for bus in schematic.buses.iter_mut().flatten() {
        bus.members.retain(|member| !empty.contains(&member.net));
    }
    if let Some(domains) = domains {
        domains.retain(|row| !empty.contains(&row.net));
    }
    Ok(())
}

fn set_memory_bytes(
    document: &mut AuthoredSchematic,
    instance: Id,
    slot: Id,
    bytes: Vec<u8>,
) -> Result<(), String> {
    if !(1..=MAX_MEMORY_BYTES).contains(&bytes.len()) {
        return Err("Enter between 1 and 256 memory bytes.".into());
    }
    if !document
        .schematic
        .instances
        .iter()
        .any(|part| part.id == instance)
    {
        return Err("Memory instance unavailable.".into());
    }
    let slots = document.memory.get_or_insert_with(Vec::new);
    let selected = slots
        .iter_mut()
        .find(|row| row.instance == instance && row.slot == slot);
    let depth = bytes.len() as u32;
    let words = Some(bytes.into_iter().map(|byte| format!("{byte:x}")).collect());
    if let Some(selected) = selected {
        if selected.word_bits != 8
            || selected.asset.is_some()
            || selected.depth > MAX_MEMORY_BYTES as u32
        {
            return Err("Select an inline 8-bit memory slot of at most 256 bytes.".into());
        }
        selected.depth = depth;
        selected.words = words;
    } else {
        slots.push(MemoryInitialization {
            instance,
            slot,
            word_bits: 8,
            depth,
            words,
            asset: None,
        });
    }
    Ok(())
}

fn translate_nm(position: &mut [i64; 2], delta: [i64; 2]) -> Result<(), String> {
    for (coordinate, delta) in position.iter_mut().zip(delta) {
        *coordinate = coordinate
            .checked_add(delta)
            .ok_or("Schematic position exceeds the coordinate range.")?;
    }
    Ok(())
}

fn connect(
    schematic: &mut Schematic,
    domains: Option<&mut Vec<NetDomain>>,
    start: Id,
    end: Id,
    wire: Id,
) -> Result<(), String> {
    let point = |id: &Id| schematic.points.iter().find(|point| &point.id == id);
    let (Some(from), Some(to)) = (point(&start), point(&end)) else {
        return Err("Select two existing connection points.".into());
    };
    if start == end || from.sheet != to.sheet {
        return Err("Select two distinct points on the same sheet.".into());
    }
    let sheet = from.sheet.clone();
    if schematic.wires.iter().any(|item| {
        item.id == wire
            || (item.start == start && item.end == end)
            || (item.start == end && item.end == start)
    }) {
        return Err("These points already have a wire.".into());
    }
    let net_for = |id: &Id| {
        schematic
            .nets
            .iter()
            .position(|net| net.points.contains(id))
    };
    let net = match (net_for(&start), net_for(&end)) {
        (Some(left), Some(right)) if left == right => schematic.nets[left].id.clone(),
        (Some(left), Some(right)) => merge_nets(schematic, domains, left, right)?,
        (Some(index), None) | (None, Some(index)) => {
            let net = &mut schematic.nets[index];
            net.points.push(if net.points.contains(&start) {
                end.clone()
            } else {
                start.clone()
            });
            net.id.clone()
        }
        (None, None) => {
            if schematic.nets.iter().any(|net| net.id == wire) {
                return Err("A net already uses this identifier.".into());
            }
            schematic.nets.push(Net {
                id: wire.clone(),
                points: vec![start.clone(), end.clone()],
                name: None,
                extensions: None,
            });
            wire.clone()
        }
    };
    schematic.wires.push(WireSegment {
        id: wire,
        sheet,
        start,
        end,
        net: Some(net),
        bends_nm: None,
    });
    Ok(())
}

fn merge_nets(
    schematic: &mut Schematic,
    domains: Option<&mut Vec<NetDomain>>,
    first: usize,
    second: usize,
) -> Result<Id, String> {
    let (keep, remove) = if schematic.nets[first].id < schematic.nets[second].id {
        (first, second)
    } else {
        (second, first)
    };
    let retained = &schematic.nets[keep];
    let joined = &schematic.nets[remove];
    if matches!((&retained.name, &joined.name), (Some(a), Some(b)) if a != b) {
        return Err("Resolve the different authored net names before connecting.".into());
    }
    let retained_id = retained.id.clone();
    let joined_id = joined.id.clone();
    let domain = |id: &Id| {
        domains
            .as_deref()
            .into_iter()
            .flatten()
            .find(|row| &row.net == id)
            .map(|row| row.domain)
    };
    let retained_domain = domain(&retained_id);
    if matches!((retained_domain, domain(&joined_id)), (Some(a), Some(b)) if a != b) {
        return Err("Resolve the different authored signal domains before connecting.".into());
    }
    if schematic.buses.iter().flatten().any(|bus| {
        let has = |id: &Id| bus.members.iter().any(|member| &member.net == id);
        has(&retained_id) && has(&joined_id)
    }) {
        return Err("Resolve the distinct bus members before connecting.".into());
    }
    let extensions = match (&retained.extensions, &joined.extensions) {
        (Some(a), Some(b)) => {
            let mut properties = a.values().clone();
            for (key, value) in b.values() {
                if properties
                    .get(key)
                    .is_some_and(|existing| existing != value)
                {
                    return Err(
                        "Resolve conflicting authored net properties before connecting.".into(),
                    );
                }
                properties.insert(key.clone(), value.clone());
            }
            Some(Properties::new(properties).map_err(|error| error.to_string())?)
        }
        (a, b) => a.clone().or_else(|| b.clone()),
    };
    let name = retained.name.clone().or_else(|| joined.name.clone());
    let joined = schematic.nets.remove(remove);
    let retained = &mut schematic.nets[keep - usize::from(remove < keep)];
    retained.points.extend(joined.points);
    retained.name = name;
    retained.extensions = extensions;
    for wire in &mut schematic.wires {
        if wire.net.as_ref() == Some(&joined_id) {
            wire.net = Some(retained_id.clone());
        }
    }
    for member in schematic
        .buses
        .iter_mut()
        .flatten()
        .flat_map(|bus| &mut bus.members)
    {
        if member.net == joined_id {
            member.net = retained_id.clone();
        }
    }
    if let Some(domains) = domains {
        if retained_domain.is_some() {
            domains.retain(|row| row.net != joined_id);
        } else if let Some(row) = domains.iter_mut().find(|row| row.net == joined_id) {
            row.net = retained_id.clone();
        }
    }
    Ok(retained_id)
}

fn board_annotation(placement: &AssemblyInstance) -> bool {
    placement.component.is_none()
        && placement.schematic.is_none()
        && placement
            .extensions
            .as_ref()
            .is_some_and(|properties| properties.values().contains_key(BOARD_ANNOTATION))
}

fn fixed_placements(assembly: &Assembly) -> HashSet<&Id> {
    let mut fixed = constrained_placements(assembly);
    fixed.extend(
        assembly
            .instances
            .iter()
            .filter(|part| part.parent.is_some() && !board_annotation(part))
            .map(|part| &part.id),
    );
    fixed
}

fn constrained_placements(assembly: &Assembly) -> HashSet<&Id> {
    let mut fixed = HashSet::new();
    for constraint in assembly.constraints.iter().flatten() {
        fixed.extend([&constraint.from.instance, &constraint.to.instance]);
    }
    for joint in assembly.joints.iter().flatten() {
        fixed.extend([&joint.from.instance, &joint.to.instance]);
    }
    for configuration in assembly.configurations.iter().flatten() {
        fixed.extend(
            configuration
                .overrides
                .iter()
                .map(|placement| &placement.instance),
        );
    }
    let parents = assembly
        .instances
        .iter()
        .map(|part| (&part.id, part.parent.as_ref()))
        .collect::<std::collections::HashMap<_, _>>();
    let mut ancestors: Vec<_> = fixed.iter().copied().collect();
    while let Some(child) = ancestors.pop() {
        if let Some(parent) = parents.get(child).copied().flatten() {
            if fixed.insert(parent) {
                ancestors.push(parent);
            }
        }
    }
    fixed
}

pub(crate) fn supports(entry: &DocumentEntry) -> bool {
    matches!(
        EngineeringSchema::for_entry(entry),
        Some(
            EngineeringSchema::SchematicV1
                | EngineeringSchema::SchematicV1_1
                | EngineeringSchema::AssemblyV1
                | EngineeringSchema::AssemblyV1_1
        )
    )
}

pub(crate) fn view(
    document: &EngineeringDocument,
) -> cirnet_project_manager::format::Result<Value> {
    Ok(match document {
        EngineeringDocument::Schematic(schematic) => schematic_view(schematic, None),
        EngineeringDocument::AuthoredSchematic(authored) => {
            schematic_view(&authored.schematic, Some(authored))
        }
        EngineeringDocument::Assembly(assembly) => assembly_view(assembly, None)?,
        EngineeringDocument::AuthoredAssembly(authored) => {
            assembly_view(&authored.assembly, Some(authored))?
        }
        _ => Value::Null,
    })
}

fn schematic_view(schematic: &Schematic, authored: Option<&AuthoredSchematic>) -> Value {
    let coordinates = |position: [i64; 2]| position.map(|value| value.to_string());
    let memory = authored.map(|document| document.memory.as_deref().unwrap_or_default());
    json!({
        "kind": "schematic",
        "sheets": schematic.sheets.iter().map(|sheet| json!({"id": sheet.id, "name": sheet.name})).collect::<Vec<_>>(),
        "annotations": schematic.annotations.iter().flatten().map(|annotation| json!({
            "id": annotation.id, "sheet": annotation.sheet, "text": annotation.text, "position": coordinates(annotation.position_nm),
        })).collect::<Vec<_>>(),
        "instances": schematic.instances.iter().map(|part| json!({
            "id": part.id, "reference": part.reference,
            "component": part.component.component, "revision": part.component.revision,
            "variant": part.component.variant, "library": part.component.library.library.resource,
            "requested_current_limit_ampere": part.extensions.as_ref()
                .and_then(|properties| properties.values().get(REQUESTED_CURRENT_LIMIT))
                .and_then(Value::as_number).map(ToString::to_string),
            "parameters": part.parameters.iter().flatten().map(|parameter| json!({
                "id": parameter.id, "value": parameter.value.to_string(), "unit": parameter.unit,
            })).collect::<Vec<_>>(),
        })).collect::<Vec<_>>(),
        "symbols": schematic.instances.iter().flat_map(|part| part.units.iter().map(|unit| json!({
            "instance": part.id, "reference": part.reference, "placement": unit.id,
            "component": part.component.component, "revision": part.component.revision,
            "variant": part.component.variant, "library": part.component.library.library.resource,
            "sheet": unit.sheet, "position": coordinates(unit.position_nm),
        }))).collect::<Vec<_>>(),
        "points": schematic.points.iter().map(|point| json!({
            "id": point.id, "sheet": point.sheet, "position": coordinates(point.position_nm),
        })).collect::<Vec<_>>(),
        "wires": schematic.wires.iter().map(|wire| json!({
            "id": wire.id, "sheet": wire.sheet, "start": wire.start, "end": wire.end,
            "bends": wire.bends_nm.iter().flatten().copied().map(coordinates).collect::<Vec<_>>(),
        })).collect::<Vec<_>>(),
        "initial_inputs": authored.and_then(|document| document.initial_inputs.as_ref()),
        "initial_controls": authored.and_then(|document| document.initial_controls.as_ref()),
        "memory_instances": memory.map(|_| schematic.instances.iter().map(|part| json!({
            "id": part.id, "reference": part.reference,
        })).collect::<Vec<_>>()),
        "memory_slots": memory.map(|slots| slots.iter().map(|row| {
            let editable = row.word_bits == 8 && row.asset.is_none() && row.depth <= MAX_MEMORY_BYTES as u32;
            let bytes = if editable {
                row.words.as_ref().and_then(|words| words.iter().map(|word| u8::from_str_radix(word, 16).ok()).collect::<Option<Vec<_>>>())
            } else {
                None
            };
            json!({"instance": row.instance, "slot": row.slot, "editable": editable, "bytes": bytes})
        }).collect::<Vec<_>>()),
    })
}

fn assembly_view(
    assembly: &Assembly,
    authored: Option<&AuthoredAssembly>,
) -> cirnet_project_manager::format::Result<Value> {
    let world = assembly.world_transforms(None)?;
    let fixed = fixed_placements(assembly);
    let constrained = constrained_placements(assembly);
    let jumpers = authored
        .and_then(|document| document.jumpers.as_deref())
        .unwrap_or_default();
    let links = assembly
        .extensions
        .as_ref()
        .and_then(|properties| properties.values().get(ASSEMBLY_PHYSICAL_LINKS_EXTENSION));
    Ok(json!({
        "kind": "assembly",
        "jumpers": jumpers,
        "physical_links": links,
        "placements": assembly.instances.iter().map(|placement| {
            let transform = world[&placement.id];
            let board = authored.and_then(|document| document.boards.iter().flatten().find(|board| board.instance == placement.id));
            let physical = authored.and_then(|document| document.parts.iter().flatten().find(|part| part.instance == placement.id));
            let mount = authored.and_then(|document| document.mounts.iter().flatten().find(|mount| mount.instance == placement.id));
            let component = placement.component.as_ref();
            json!({
                "id": placement.id, "name": placement.name.as_deref().unwrap_or(placement.id.as_str()),
                "position": [transform[0][3], transform[1][3], transform[2][3]],
                "local_pose": placement.transform,
                "transform": [
                    transform[0][0], transform[0][1], transform[0][2],
                    transform[1][0], transform[1][1], transform[1][2],
                    transform[2][0], transform[2][1], transform[2][2],
                ],
                "component": component.map(|part| json!({"id": part.component, "revision": part.revision,
                    "variant": part.variant, "library": part.library.library.resource})),
                "schematic_instance": placement.schematic.as_ref().map(|reference| reference.instance.clone()),
                "instrument": placement.extensions.as_ref().and_then(|properties| properties.values().get(BENCH_INSTRUMENT))
                    .and_then(Value::as_str).filter(|kind| matches!(*kind, "OSCILLOSCOPE" | "GENERATOR")),
                "annotation": placement.extensions.as_ref().and_then(|properties| properties.values().get(BOARD_ANNOTATION)),
                "parent": placement.parent,
                "board": board.map(|row| json!({"id": row.board.board, "revision": row.board.revision, "library": row.board.library.library.resource})),
                "physical": physical.is_some(),
                "package": physical.map(|part| json!({"id": part.package, "revision": part.package_revision})),
                "profile": physical.and_then(|part| part.profile.as_ref().zip(part.profile_revision.as_ref()))
                    .map(|(id, revision)| json!({"id": id, "revision": revision})),
                "mount": mount,
                "movable": !fixed.contains(&placement.id),
                "releasable": mount.is_some() && !constrained.contains(&placement.id),
            })
        }).collect::<Vec<_>>(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use cirnet_project_manager::format::Limits;

    #[test]
    fn copying_an_assembly_selection_preserves_authored_data_and_rejects_a_stale_batch() {
        let mut document = EngineeringDocument::AuthoredAssembly(serde_json::from_value(json!({
            "assembly":{"name":"Workbench","instances":[
                {"id":"scope","transform":{"translation_mm":[1,2,3],"rotation_xyzw":[0,0,0,1],"scale":[1,1,1]},
                 "extensions":{"cirnet.bench-instrument":"OSCILLOSCOPE"}},
                {"id":"generator","transform":{"translation_mm":[11,4,8],"rotation_xyzw":[0,0,0,1],"scale":[1,1,1]},
                 "extensions":{"cirnet.bench-instrument":"GENERATOR"}}
            ]}
        })).unwrap());
        let edit = |second| {
            serde_json::from_value::<DesignEdit>(json!({
            "kind":"copy_assembly_selection",
            "instances":[{"source":"scope","instance":"scope-copy"},{"source":second,"instance":"generator-copy"}],
            "links":[],
            "delta_mm":[8,0,5]
        })).unwrap()
        };
        let before = document.clone();
        assert!(edit("missing").apply(&mut document).is_err());
        assert_eq!(document, before);
        edit("generator").apply(&mut document).unwrap();
        let EngineeringDocument::AuthoredAssembly(authored) = document else {
            panic!()
        };
        let rows = authored.assembly.instances;
        assert_eq!(rows.len(), 4);
        assert_eq!(rows[2].transform.translation_mm, [9., 2., 8.]);
        assert_eq!(rows[3].transform.translation_mm, [19., 4., 13.]);
        assert_eq!(rows[2].extensions, rows[0].extensions);
        assert_eq!(rows[3].extensions, rows[1].extensions);
    }

    #[test]
    fn moving_a_board_annotation_uses_its_parent_frame_and_moves_once_with_the_board() {
        let turn = std::f64::consts::FRAC_1_SQRT_2;
        let assembly: Assembly = serde_json::from_value(json!({
            "name":"Workbench",
            "instances":[
                {"id":"board","transform":{
                    "translation_mm":[15.0,1.0,3.0],"rotation_xyzw":[0.0,turn,0.0,turn],
                    "scale":[1.0,1.0,1.0]}},
                {"id":"note","parent":"board","transform":{
                    "translation_mm":[3.0,5.0,7.0],"rotation_xyzw":[0.0,0.0,0.0,1.0],"scale":[1.0,1.0,1.0]},
                 "extensions":{"cirnet.board-annotation":{"version":1,"text":"5 V","fontSizeMm":4,
                    "textColor":"#123456","backgroundColor":"#ffffff","paddingMm":1}}}
            ]
        })).unwrap();
        let id = |name| Id::new(name).unwrap();
        let note = id("note");
        let board = id("board");
        let world_x = |document: &EngineeringDocument| {
            let EngineeringDocument::Assembly(assembly) = document else {
                unreachable!()
            };
            assembly.world_transforms(None).unwrap()[&note][0][3]
        };
        let mut document = EngineeringDocument::Assembly(assembly);
        let before = world_x(&document);
        DesignEdit::MoveInstance {
            instance: note.clone(),
            delta_mm: [2., 0., 0.],
        }
        .apply(&mut document)
        .unwrap();
        assert!((world_x(&document) - before - 2.).abs() < 1e-10);
        DesignEdit::MoveInstances {
            instances: vec![note.clone(), board],
            delta_mm: [3., 0., 0.],
        }
        .apply(&mut document)
        .unwrap();
        assert!((world_x(&document) - before - 5.).abs() < 1e-10);
    }

    #[test]
    fn removing_a_board_preserves_the_note_world_pose() {
        let mut assembly: Assembly = serde_json::from_value(json!({
            "name":"Workbench",
            "instances":[
                {"id":"table","transform":{
                    "translation_mm":[2.0,0.0,4.0],"rotation_xyzw":[0.0,0.0,0.0,1.0],"scale":[1.0,1.0,1.0]}},
                {"id":"board","parent":"table","transform":{
                    "translation_mm":[15.0,1.0,3.0],"rotation_xyzw":[0.0,0.7071067811865475,0.0,0.7071067811865476],
                    "scale":[1.0,1.0,1.0]}},
                {"id":"note","parent":"board","transform":{
                    "translation_mm":[3.0,5.0,7.0],"rotation_xyzw":[0.0,0.0,0.0,1.0],"scale":[1.0,1.0,1.0]},
                 "extensions":{"cirnet.board-annotation":{"version":1,"text":"5 V","fontSizeMm":4,
                    "textColor":"#123456","backgroundColor":"#ffffff","paddingMm":1}}}
            ]
        }))
        .unwrap();
        let board = Id::new("board").unwrap();
        let note = Id::new("note").unwrap();
        let before = assembly.world_transforms(None).unwrap()[&note];
        remove_placement(&mut assembly, &board, true).unwrap();
        let world = assembly.world_transforms(None).unwrap();
        assert!(!world.contains_key(&board));
        let saved = assembly
            .instances
            .iter()
            .find(|part| part.id == note)
            .unwrap();
        assert_eq!(saved.parent.as_ref().unwrap().as_str(), "table");
        assert_eq!(
            saved.extensions.as_ref().unwrap().values()[BOARD_ANNOTATION]["text"],
            "5 V"
        );
        for (saved, previous) in world[&note].iter().flatten().zip(before.iter().flatten()) {
            assert!((saved - previous).abs() < 1e-12);
        }
    }

    #[test]
    fn native_annotation_edits_preserve_plain_text_and_leave_electrical_instances_unchanged() {
        let entry = schematic_entry();
        let limits = Limits::default();
        let fixture = include_bytes!("../../../e2e/lab/fixtures/native-and/schematic.cirsch");
        let (mut document, extensions) =
            EngineeringDocument::decode(&entry, fixture, &limits).unwrap();
        let original: Value = serde_json::from_slice(fixture).unwrap();
        let edit: DesignEdit = serde_json::from_value(json!({
            "kind":"set_annotation", "id":"note", "sheet":"main", "position_nm":[12000,-15000],
            "text":"Điện trở < 1 kΩ\n<b>plain</b>"
        }))
        .unwrap();
        edit.apply(&mut document).unwrap();
        let current = document.encode(&entry, extensions, &limits).unwrap();
        let saved: Value = serde_json::from_slice(&current).unwrap();
        let drawing = &saved["payload"]["schematic"];
        assert_eq!(
            drawing["instances"],
            original["payload"]["schematic"]["instances"]
        );
        assert_eq!(drawing["nets"], original["payload"]["schematic"]["nets"]);
        assert_eq!(
            drawing["annotations"][0]["text"],
            "Điện trở < 1 kΩ\n<b>plain</b>"
        );
        let edit: DesignEdit =
            serde_json::from_value(json!({"kind":"remove_annotation","id":"note"})).unwrap();
        edit.apply(&mut document).unwrap();
        let EngineeringDocument::AuthoredSchematic(schematic) = document else {
            panic!("Expected authored schematic")
        };
        assert!(schematic.schematic.annotations.unwrap().is_empty());
    }

    #[test]
    fn editing_a_parameter_preserves_decimal_value_and_existing_tolerance() {
        let entry = schematic_entry();
        let mut source: Value = serde_json::from_slice(include_bytes!(
            "../../../e2e/lab/fixtures/native-and/schematic.cirsch"
        ))
        .unwrap();
        let instance = source["payload"]["schematic"]["instances"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|row| row["id"] == "G")
            .unwrap();
        instance["parameters"][0]["tolerance_ppm"] = json!(15);
        let entry = &entry;
        let limits = &Limits::default();
        let (mut document, _) =
            EngineeringDocument::decode(entry, &serde_json::to_vec(&source).unwrap(), limits)
                .unwrap();
        let request = |unit| {
            serde_json::from_value::<DesignEdit>(json!({
                "kind":"set_component_parameter","instance":"G","parameter":"delay",
                "value":"9e-9","unit":unit
            }))
            .unwrap()
        };
        assert!(request("volt").apply(&mut document).is_err());
        request("second").apply(&mut document).unwrap();
        let EngineeringDocument::AuthoredSchematic(schematic) = document else {
            panic!("An authored schematic is required");
        };
        let parameters = schematic
            .schematic
            .instances
            .iter()
            .find(|part| part.id.as_str() == "G")
            .unwrap()
            .parameters
            .as_ref()
            .unwrap();
        assert_eq!(parameters.len(), 1);
        assert_eq!(parameters[0].value.as_f64(), Some(9e-9));
        assert_eq!(parameters[0].tolerance_ppm, Some(15));
    }

    #[test]
    fn connecting_compatible_nets_retargets_their_wires_and_declared_domain() {
        let mut input: Value = serde_json::from_str(include_str!(
            "../../../e2e/lab/fixtures/native-and/schematic.cirsch"
        ))
        .unwrap();
        input["payload"]["schematic"]["wires"] = json!([
            {"id":"before","sheet":"main","start":"SW2-q","end":"G-right","net":"right"}
        ]);
        let entry = schematic_entry();
        let (mut document, extensions) = EngineeringDocument::decode(
            &entry,
            &serde_json::to_vec(&input).unwrap(),
            &Limits::default(),
        )
        .unwrap();

        let edit: DesignEdit = serde_json::from_value(json!({
            "kind":"connect_points","start":"G-left","end":"G-right","wire":"join"
        }))
        .unwrap();
        edit.apply(&mut document).unwrap();
        let bytes = document
            .encode(&entry, extensions, &Limits::default())
            .unwrap();
        let result: Value = serde_json::from_slice(&bytes).unwrap();
        let schematic = &result["payload"]["schematic"];
        assert_eq!(schematic["nets"].as_array().unwrap().len(), 3);
        assert_eq!(
            schematic["nets"]
                .as_array()
                .unwrap()
                .iter()
                .find(|net| net["id"] == "left")
                .unwrap()["points"],
            json!(["G-left", "SW1-q", "SW2-q", "G-right"])
        );
        assert_eq!(schematic["wires"][0]["net"], "left");
        assert_eq!(schematic["wires"][1]["net"], "left");
        assert_eq!(
            result["payload"]["net_domains"],
            json!([
                {"net":"left","domain":"digital"}, {"net":"result","domain":"digital"},
                {"net":"clock","domain":"clock"}
            ])
        );
    }

    #[test]
    fn incompatible_declared_net_domains_leave_the_schematic_unchanged() {
        let entry = schematic_entry();
        let bytes = include_bytes!("../../../e2e/lab/fixtures/native-and/schematic.cirsch");
        let (mut document, extensions) =
            EngineeringDocument::decode(&entry, bytes, &Limits::default()).unwrap();
        let before = document
            .encode(&entry, extensions.clone(), &Limits::default())
            .unwrap();
        let edit: DesignEdit = serde_json::from_value(json!({
            "kind":"connect_points","start":"G-left","end":"CLK-tick","wire":"join"
        }))
        .unwrap();
        assert!(edit.apply(&mut document).is_err());
        assert_eq!(
            document
                .encode(&entry, extensions, &Limits::default())
                .unwrap(),
            before
        );
    }

    #[test]
    fn a_placed_library_variant_uses_its_exact_symbol_pins() {
        let schematic = schematic_entry();
        let limits = Limits::default();
        let (mut document, extensions) = EngineeringDocument::decode(
            &schematic,
            include_bytes!("../../../e2e/lab/fixtures/native-and/schematic.cirsch"),
            &limits,
        )
        .unwrap();
        let library_entry: DocumentEntry = serde_json::from_value(json!({
            "id":"lab-library","kind":"library","schema_version":"cirnet-library-1.1",
            "path":"lab-library.cirlib","links":[]
        }))
        .unwrap();
        let library_bytes =
            include_bytes!("../../../e2e/lab/fixtures/native-and/lab-library.cirlib");
        let (library, _) =
            EngineeringDocument::decode(&library_entry, library_bytes, &limits).unwrap();
        let placement: ComponentPlacement = serde_json::from_value(json!({
            "instance":"SW3","reference":"SW3","library":"lab-library","component":"source",
            "revision":"r1","variant":"logical","sheet":"main","position_nm":[12000,48000]
        }))
        .unwrap();
        place_component(
            &mut document,
            &library,
            &Digest::of(library_bytes),
            placement,
        )
        .unwrap();
        let saved: Value =
            serde_json::from_slice(&document.encode(&schematic, extensions, &limits).unwrap())
                .unwrap();
        let data = &saved["payload"]["schematic"];
        let placed = data["instances"].as_array().unwrap().last().unwrap();
        assert_eq!(placed["id"], "SW3");
        assert_eq!(placed["component"]["component"], "source");
        assert_eq!(
            placed["component"]["library"]["library"]["sha256"],
            "dc450adc0f268eb54b3f2f8020a5f9c14d600aa1b666a8e61df202dd12bc65a5"
        );
        let terminal = data["points"].as_array().unwrap().last().unwrap();
        assert_eq!(terminal["pin"]["instance"], "SW3");
        assert_eq!(terminal["pin"]["symbol_pin"], "q");
        assert_eq!(terminal["pin"]["logical_pin"], "q");
        assert_eq!(terminal["position_nm"], json!([12000, 48000]));
    }

    #[test]
    fn removing_an_instance_clears_its_points_wires_and_owned_inputs() {
        let entry = schematic_entry();
        let limits = Limits::default();
        let (mut document, extensions) = EngineeringDocument::decode(
            &entry,
            include_bytes!("../../../e2e/lab/fixtures/native-and/schematic.cirsch"),
            &limits,
        )
        .unwrap();
        let apply = |document: &mut EngineeringDocument, command: Value| {
            serde_json::from_value::<DesignEdit>(command)
                .unwrap()
                .apply(document)
                .unwrap();
        };
        apply(
            &mut document,
            json!({"kind":"connect_points","start":"G-left","end":"SW1-q","wire":"first"}),
        );
        apply(
            &mut document,
            json!({"kind":"remove_component","instance":"SW1"}),
        );
        let saved: Value =
            serde_json::from_slice(&document.encode(&entry, extensions, &limits).unwrap()).unwrap();
        let data = &saved["payload"]["schematic"];
        assert_eq!(data["instances"].as_array().unwrap().len(), 5);
        assert!(
            data["points"]
                .as_array()
                .unwrap()
                .iter()
                .all(|point| point["id"] != "SW1-q")
        );
        assert_eq!(data["nets"][0], json!({"id":"left","points":["G-left"]}));
        assert_eq!(data["wires"], json!([]));
        assert_eq!(saved["payload"]["initial_controls"], json!([]));
        assert_eq!(saved["payload"]["initial_inputs"][0]["instance"], "P");
    }

    fn schematic_entry() -> DocumentEntry {
        serde_json::from_value(json!({
            "id": "schematic", "kind": "schematic", "schema_version": "cirnet-schematic-1.1",
            "path": "schematic.cirsch", "links": [{"relationship": "library", "target": "lab-library"}],
        }))
        .unwrap()
    }

    #[test]
    fn byte_image_edit_preserves_other_slots_and_rejects_asset_replacement() {
        let resource = include_str!("../../../e2e/lab/fixtures/native-and/schematic.cirsch");
        let entry = schematic_entry();
        let mut input: Value = serde_json::from_str(resource).unwrap();
        input["payload"]["memory"] = json!([
            {"instance": "G", "slot": "flash", "word_bits": 8, "depth": 1,
             "asset": {"resource": "flash-image", "sha256": "0000000000000000000000000000000000000000000000000000000000000000"}},
            {"instance": "G", "slot": "wide", "word_bits": 16, "depth": 1, "words": ["feed"]},
        ]);
        let (mut doc, extensions) = EngineeringDocument::decode(
            &entry,
            &serde_json::to_vec(&input).unwrap(),
            &Limits::default(),
        )
        .unwrap();
        let edit = |slot: &str, bytes: Value| {
            serde_json::from_value::<DesignEdit>(json!({
                "kind": "set_memory_bytes", "instance": "G", "slot": slot, "bytes": bytes,
            }))
            .unwrap()
        };
        assert!(edit("flash", json!([4])).apply(&mut doc).is_err());
        assert!(edit("wide", json!([4])).apply(&mut doc).is_err());
        assert!(edit("ram", json!([])).apply(&mut doc).is_err());
        assert!(edit("ram", json!(vec![0; 257])).apply(&mut doc).is_err());
        edit("ram", json!([0, 15, 255])).apply(&mut doc).unwrap();
        edit("ram", json!([0, 8])).apply(&mut doc).unwrap();
        let bytes = doc.encode(&entry, extensions, &Limits::default()).unwrap();
        let output: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(
            output["payload"]["memory"],
            json!([
                input["payload"]["memory"][0], input["payload"]["memory"][1],
                {"instance": "G", "slot": "ram", "word_bits": 8, "depth": 2, "words": ["0", "8"]},
            ])
        );
        assert_eq!(
            output["payload"]["schematic"],
            input["payload"]["schematic"]
        );
        assert_eq!(
            view(&doc).unwrap()["memory_slots"][2],
            json!({
                "instance": "G", "slot": "ram", "editable": true, "bytes": [0, 8],
            })
        );
    }
}
