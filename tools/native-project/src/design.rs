use cirnet_project_manager::format::{
    DocumentEntry,
    engineering::{
        Assembly, AuthoredAssembly, EngineeringDocument, EngineeringSchema, Id, Net, Schematic,
        WireSegment,
    },
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum DesignEdit {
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
    MoveInstance {
        instance: Id,
        delta_mm: [f64; 3],
    },
}

impl DesignEdit {
    pub(crate) fn apply(self, document: &mut EngineeringDocument) -> Result<(), String> {
        match document {
            EngineeringDocument::Schematic(schematic) => self.schematic(schematic),
            EngineeringDocument::AuthoredSchematic(authored) => {
                self.schematic(&mut authored.schematic)
            }
            EngineeringDocument::Assembly(assembly) => self.assembly(assembly),
            EngineeringDocument::AuthoredAssembly(authored) => {
                // Check the physical relationships before taking a mutable borrow of the placement.
                let Self::MoveInstance { instance, .. } = &self else {
                    return Err("This edit requires a native schematic.".into());
                };
                if physical_dependencies(authored).contains(instance) {
                    return Err("Placement uses a board, mount or routing relationship.".into());
                }
                self.assembly(&mut authored.assembly)
            }
            _ => Err("This resource has no graphical editor.".into()),
        }
    }

    fn schematic(self, schematic: &mut Schematic) -> Result<(), String> {
        match self {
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
            Self::ConnectPoints { start, end, wire } => connect(schematic, start, end, wire),
            _ => Err("This edit requires a native assembly.".into()),
        }
    }

    fn assembly(self, assembly: &mut Assembly) -> Result<(), String> {
        let Self::MoveInstance { instance, delta_mm } = self else {
            return Err("This edit requires a native schematic.".into());
        };
        if fixed_placements(assembly).contains(&instance) {
            return Err("Only free, unconstrained assembly placements can be moved here.".into());
        }
        let placement = assembly
            .instances
            .iter_mut()
            .find(|part| part.id == instance)
            .ok_or_else(|| "Assembly instance unavailable.".to_string())?;
        for (coordinate, delta) in placement.transform.translation_mm.iter_mut().zip(delta_mm) {
            *coordinate += delta;
        }
        Ok(())
    }
}

fn translate_nm(position: &mut [i64; 2], delta: [i64; 2]) -> Result<(), String> {
    for (coordinate, delta) in position.iter_mut().zip(delta) {
        *coordinate = coordinate
            .checked_add(delta)
            .ok_or("Schematic position exceeds the coordinate range.")?;
    }
    Ok(())
}

fn connect(schematic: &mut Schematic, start: Id, end: Id, wire: Id) -> Result<(), String> {
    let point = |id: &Id| schematic.points.iter().find(|point| &point.id == id);
    let (Some(from), Some(to)) = (point(&start), point(&end)) else {
        return Err("Select two existing connection points.".into());
    };
    if start == end || from.sheet != to.sheet {
        return Err("Select two distinct points on the same sheet.".into());
    }
    let sheet = from.sheet.clone();
    if schematic.wires.iter().any(|item| {
        (item.start == start && item.end == end) || (item.start == end && item.end == start)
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
        (Some(_), Some(_)) => {
            return Err(
                "Merging distinct authored nets requires explicit net reconciliation.".into(),
            );
        }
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

fn physical_dependencies(authored: &AuthoredAssembly) -> HashSet<&Id> {
    let mut fixed = HashSet::new();
    for mount in authored.mounts.iter().flatten() {
        fixed.extend([&mount.instance, &mount.board]);
    }
    for wire in authored.jumpers.iter().flatten() {
        fixed.extend([&wire.start.board, &wire.end.board]);
        fixed.extend(wire.frame.as_ref());
        fixed.extend(
            wire.points
                .iter()
                .flatten()
                .filter_map(|point| point.frame.as_ref()),
        );
    }
    fixed
}

fn fixed_placements(assembly: &Assembly) -> HashSet<&Id> {
    let mut fixed = HashSet::new();
    for part in &assembly.instances {
        if let Some(parent) = &part.parent {
            fixed.extend([&part.id, parent]);
        }
    }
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
        EngineeringDocument::Schematic(schematic) => schematic_view(schematic),
        EngineeringDocument::AuthoredSchematic(authored) => schematic_view(&authored.schematic),
        EngineeringDocument::Assembly(assembly) => assembly_view(assembly, None)?,
        EngineeringDocument::AuthoredAssembly(authored) => {
            assembly_view(&authored.assembly, Some(authored))?
        }
        _ => Value::Null,
    })
}

fn schematic_view(schematic: &Schematic) -> Value {
    let coordinates = |position: [i64; 2]| position.map(|value| value.to_string());
    json!({
        "kind": "schematic",
        "sheets": schematic.sheets.iter().map(|sheet| json!({"id": sheet.id, "name": sheet.name})).collect::<Vec<_>>(),
        "symbols": schematic.instances.iter().flat_map(|part| part.units.iter().map(|unit| json!({
            "instance": part.id, "reference": part.reference, "placement": unit.id,
            "sheet": unit.sheet, "position": coordinates(unit.position_nm),
        }))).collect::<Vec<_>>(),
        "points": schematic.points.iter().map(|point| json!({
            "id": point.id, "sheet": point.sheet, "position": coordinates(point.position_nm),
        })).collect::<Vec<_>>(),
        "wires": schematic.wires.iter().map(|wire| json!({
            "id": wire.id, "sheet": wire.sheet, "start": wire.start, "end": wire.end,
            "bends": wire.bends_nm.iter().flatten().copied().map(coordinates).collect::<Vec<_>>(),
        })).collect::<Vec<_>>(),
    })
}

fn assembly_view(
    assembly: &Assembly,
    authored: Option<&AuthoredAssembly>,
) -> cirnet_project_manager::format::Result<Value> {
    let world = assembly.world_transforms(None)?;
    let mut fixed = fixed_placements(assembly);
    if let Some(authored) = authored {
        fixed.extend(physical_dependencies(authored));
    }
    Ok(json!({
        "kind": "assembly",
        "placements": assembly.instances.iter().map(|placement| {
            let transform = world[&placement.id];
            json!({
                "id": placement.id, "name": placement.name.as_deref().unwrap_or(placement.id.as_str()),
                "position": [transform[0][3], transform[1][3], transform[2][3]],
                "movable": !fixed.contains(&placement.id),
            })
        }).collect::<Vec<_>>(),
    }))
}
