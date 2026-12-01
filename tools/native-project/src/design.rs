use cirnet_contracts_format_projection::ASSEMBLY_PHYSICAL_LINKS_EXTENSION;
use cirnet_contracts_native::circuit_graph::{PhysicalEndpoint, PhysicalLink};
use cirnet_project_manager::format::{
    Digest, DocumentEntry,
    engineering::{
        Assembly, AuthoredAssembly, AuthoredSchematic, ComponentReference, ConnectionPoint,
        EngineeringDocument, EngineeringSchema, Id, InitialControl, InitialInput, Library,
        LibraryReference, LogicLevel, MemoryInitialization, Net, NetDomain, Orientation,
        PinInstance, PinnedResource, PointKind, Properties, Schematic, SchematicInstance,
        SymbolPlacement, WireSegment,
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

fn remove_assembly_instance(
    document: &mut EngineeringDocument,
    instance: &Id,
) -> Result<(), String> {
    match document {
        EngineeringDocument::Assembly(assembly) => remove_placement(assembly, instance),
        EngineeringDocument::AuthoredAssembly(authored) => {
            remove_placement(&mut authored.assembly, instance)?;
            if let Some(parts) = &mut authored.parts {
                parts.retain(|part| part.instance != *instance);
            }
            if let Some(mounts) = &mut authored.mounts {
                mounts.retain(|mount| mount.instance != *instance);
            }
            if let Some(boards) = &mut authored.boards {
                boards.retain(|board| board.instance != *instance);
            }
            if let Some(wires) = &mut authored.jumpers {
                wires.retain(|wire| wire.start.board != *instance && wire.end.board != *instance);
            }
            Ok(())
        }
        _ => Err("This edit requires a native assembly.".into()),
    }
}

fn remove_placement(assembly: &mut Assembly, instance: &Id) -> Result<(), String> {
    if !assembly.instances.iter().any(|part| part.id == *instance) {
        return Err("Assembly instance unavailable.".into());
    }
    if assembly
        .instances
        .iter()
        .any(|part| part.parent.as_ref() == Some(instance))
    {
        return Err("Move or remove the placements that depend on this frame first.".into());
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
    assembly.instances.retain(|part| part.id != *instance);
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
    RemovePhysicalLink {
        link: Id,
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
    MoveInstance {
        instance: Id,
        #[serde(deserialize_with = "crate::assembly::coordinates")]
        delta_mm: [f64; 3],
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
        if let Self::RemovePhysicalLink { link } = self {
            let assembly = match document {
                EngineeringDocument::Assembly(assembly) => assembly,
                EngineeringDocument::AuthoredAssembly(authored) => &mut authored.assembly,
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

    fn schematic(
        self,
        schematic: &mut Schematic,
        domains: Option<&mut Vec<NetDomain>>,
    ) -> Result<(), String> {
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
            Self::ConnectPoints { start, end, wire } => {
                connect(schematic, domains, start, end, wire)
            }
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
    let mut fixed = fixed_placements(assembly);
    if let Some(authored) = authored {
        fixed.extend(physical_dependencies(authored));
    }
    Ok(json!({
        "kind": "assembly",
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
                "board": board.map(|row| json!({"id": row.board.board, "revision": row.board.revision, "library": row.board.library.library.resource})),
                "physical": physical.is_some(),
                "package": physical.map(|part| json!({"id": part.package, "revision": part.package_revision})),
                "profile": physical.and_then(|part| part.profile.as_ref().zip(part.profile_revision.as_ref()))
                    .map(|(id, revision)| json!({"id": id, "revision": revision})),
                "mount": mount,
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
