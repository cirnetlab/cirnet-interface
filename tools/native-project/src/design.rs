use cirnet_contracts_format_projection::ASSEMBLY_PHYSICAL_LINKS_EXTENSION;
use cirnet_contracts_native::circuit_graph::PhysicalLink;
use cirnet_project_manager::format::{
    DocumentEntry,
    engineering::{
        Assembly, AuthoredAssembly, AuthoredSchematic, EngineeringDocument, EngineeringSchema, Id,
        MemoryInitialization, Net, Properties, Schematic, WireSegment,
    },
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;

const MAX_MEMORY_BYTES: usize = 256;

pub(crate) fn add_physical_link(
    document: &mut EngineeringDocument,
    link: PhysicalLink,
) -> Result<(), String> {
    let assembly = match document {
        EngineeringDocument::Assembly(assembly) => assembly,
        EngineeringDocument::AuthoredAssembly(authored) => &mut authored.assembly,
        _ => return Err("Physical links require an assembly resource.".into()),
    };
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
    links.push(link);
    let encoded = serde_json::to_value(links).map_err(|error| error.to_string())?;
    values.insert(ASSEMBLY_PHYSICAL_LINKS_EXTENSION.into(), encoded);
    assembly.extensions = Some(Properties::new(values).map_err(|error| error.to_string())?);
    Ok(())
}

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
    SetMemoryBytes {
        instance: Id,
        slot: Id,
        bytes: Vec<u8>,
    },
}

impl DesignEdit {
    pub(crate) fn apply(self, document: &mut EngineeringDocument) -> Result<(), String> {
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
        EngineeringDocument::Schematic(schematic) => schematic_view(schematic, None),
        EngineeringDocument::AuthoredSchematic(authored) => schematic_view(
            &authored.schematic,
            Some(authored.memory.as_deref().unwrap_or_default()),
        ),
        EngineeringDocument::Assembly(assembly) => assembly_view(assembly, None)?,
        EngineeringDocument::AuthoredAssembly(authored) => {
            assembly_view(&authored.assembly, Some(authored))?
        }
        _ => Value::Null,
    })
}

fn schematic_view(schematic: &Schematic, memory: Option<&[MemoryInitialization]>) -> Value {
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

#[cfg(test)]
mod tests {
    use super::*;
    use cirnet_project_manager::format::Limits;

    #[test]
    fn byte_image_edit_preserves_other_slots_and_rejects_asset_replacement() {
        let resource = include_str!("../../../e2e/lab/fixtures/native-and/schematic.cirsch");
        let entry: DocumentEntry = serde_json::from_value(json!({
            "id": "schematic", "kind": "schematic", "schema_version": "cirnet-schematic-1.1",
            "path": "schematic.cirsch", "links": [{"relationship": "library", "target": "lab-library"}],
        })).unwrap();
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
