use crate::{assembly, design};
use cirnet_project_manager::format::{
    Digest,
    engineering::{
        Assembly, AuthoredLibrary, BoardDefinition, ComponentReference, EngineeringDocument, Id,
        PinnedResource,
    },
};

const CERAMIC: &str = "GENERIC-CAPACITOR-CERAMIC";
const ELECTROLYTIC: &str = "GENERIC-CAPACITOR-ELECTROLYTIC";
pub(crate) const LIBRARY: &str = "cirnet-standard";

pub(crate) struct Replacement {
    previous: ComponentReference,
    next: ComponentReference,
    source_pins: [&'static str; 2],
    target_pins: [Id; 2],
}

impl Replacement {
    fn pin(&self, id: &str) -> Option<&Id> {
        self.source_pins
            .iter()
            .position(|pin| *pin == id)
            .map(|index| &self.target_pins[index])
    }
}

pub(crate) fn replace_schematic(
    document: &mut EngineeringDocument,
    instance: &Id,
    revision: &Id,
    catalog: &AuthoredLibrary,
    digest: &Digest,
) -> Result<Replacement, String> {
    let schematic = match document {
        EngineeringDocument::Schematic(schematic) => schematic,
        EngineeringDocument::AuthoredSchematic(authored) => &mut authored.schematic,
        _ => return Err("Capacitor replacement requires a native schematic.".into()),
    };
    let selected = schematic
        .instances
        .iter_mut()
        .find(|item| &item.id == instance)
        .ok_or("Select a schematic capacitor.")?;
    let previous = selected.component.clone();
    if previous.library.library.resource.as_str() != LIBRARY
        || &previous.library.library.sha256 != digest
        || previous.library.version != catalog.library.version
        || previous.variant.as_str() != "standard"
    {
        return Err("Select a capacitor from the exact linked standard catalog.".into());
    }
    let (target, source_pins, target_pins) = match previous.component.as_str() {
        CERAMIC => (ELECTROLYTIC, ["A", "B"], ["PLUS", "MINUS"]),
        ELECTROLYTIC => (CERAMIC, ["PLUS", "MINUS"], ["A", "B"]),
        _ => return Err("Select a standard ceramic or electrolytic capacitor.".into()),
    };
    let component = catalog
        .library
        .components
        .iter()
        .find(|part| part.id.as_str() == target && &part.revision == revision)
        .ok_or("The replacement capacitor revision is unavailable in the linked catalog.")?;
    let variant = component
        .variants
        .iter()
        .find(|variant| variant.id == previous.variant)
        .ok_or("The replacement standard variant is unavailable.")?;
    let [binding] = variant.units.as_slice() else {
        return Err("The replacement symbol is unavailable.".into());
    };
    let [unit] = selected.units.as_mut_slice() else {
        return Err("The authored capacitor requires one symbol placement.".into());
    };
    if binding.pins.len() != 2
        || !target_pins.iter().all(|name| {
            binding
                .pins
                .iter()
                .any(|pin| pin.logical_pin.as_str() == *name && pin.symbol_pin == pin.logical_pin)
        })
    {
        return Err("The replacement does not expose the standard terminal mapping.".into());
    }
    let target_pins = target_pins.map(|pin| Id::new(pin).expect("static capacitor terminal ID"));
    let next = ComponentReference {
        component: component.id.clone(),
        revision: component.revision.clone(),
        variant: variant.id.clone(),
        library: previous.library.clone(),
    };
    let replacement = Replacement {
        previous,
        next,
        source_pins,
        target_pins,
    };
    unit.symbol = binding.symbol.clone();
    unit.unit = binding.unit.clone();
    for pin in schematic
        .points
        .iter_mut()
        .filter_map(|point| point.pin.as_mut())
        .filter(|pin| &pin.instance == instance)
    {
        if pin.placement != unit.id || pin.logical_pin != pin.symbol_pin {
            return Err("The authored capacitor terminal binding is unavailable.".into());
        }
        let target = replacement
            .pin(pin.logical_pin.as_str())
            .ok_or("Unknown authored capacitor terminal.")?;
        pin.logical_pin = target.clone();
        pin.symbol_pin = target.clone();
    }
    selected.component = replacement.next.clone();
    Ok(replacement)
}

fn repin_layout(
    layout: &mut Assembly,
    source: &PinnedResource,
    original: &Digest,
    instance: &Id,
    replacement: &Replacement,
) -> Result<(bool, Vec<Id>), String> {
    let mut changed = false;
    let mut affected = Vec::new();
    for placement in &mut layout.instances {
        let Some(pin) = placement
            .schematic
            .as_mut()
            .filter(|pin| pin.document.resource == source.resource)
        else {
            continue;
        };
        if &pin.document.sha256 != original {
            return Err("The dependent assembly has a stale schematic revision.".into());
        }
        pin.document.sha256 = source.sha256.clone();
        changed = true;
        if &pin.instance != instance {
            continue;
        }
        if placement.component.as_ref() != Some(&replacement.previous) {
            return Err("The assembly and schematic capacitor references disagree.".into());
        }
        placement.component = Some(replacement.next.clone());
        affected.push(placement.id.clone());
    }
    for instance in &affected {
        design::remap_physical_ports(layout, instance, |pin| replacement.pin(pin).map(Id::as_str))?;
    }
    Ok((changed, affected))
}

pub(crate) fn replace_assembly(
    document: &mut EngineeringDocument,
    schematic: &EngineeringDocument,
    source: PinnedResource,
    original: &Digest,
    instance: &Id,
    replacement: &Replacement,
    catalog: &AuthoredLibrary,
    board: Option<&BoardDefinition>,
    candidate: Option<assembly::Placement>,
) -> Result<bool, String> {
    let (changed, affected) = match document {
        EngineeringDocument::Assembly(layout) => {
            repin_layout(layout, &source, original, instance, replacement)?
        }
        EngineeringDocument::AuthoredAssembly(layout) => repin_layout(
            &mut layout.assembly,
            &source,
            original,
            instance,
            replacement,
        )?,
        _ => return Err("Select a native assembly.".into()),
    };
    let EngineeringDocument::AuthoredAssembly(layout) = document else {
        return if candidate.is_none() {
            Ok(changed)
        } else {
            Err("Mounting requires a native assembly 1.1.".into())
        };
    };
    let mut candidate_used = false;
    for placement in affected {
        let part = layout
            .parts
            .iter_mut()
            .flatten()
            .find(|part| part.instance == placement)
            .ok_or("The original capacitor package is unavailable.")?;
        let mut packages = catalog.packages.iter().flatten().filter(|package| {
            package.component == replacement.next.component
                && package.component_revision == replacement.next.revision
                && package.variant == replacement.next.variant
        });
        let package = packages
            .next()
            .ok_or("The replacement capacitor package is unavailable.")?;
        if packages.next().is_some() {
            return Err("The replacement capacitor package is ambiguous.".into());
        }
        part.component = replacement.next.clone();
        part.package = package.id.clone();
        part.package_revision = package.revision.clone();
        part.profile = None;
        part.profile_revision = None;
        part.geometry_revision = None;
        let Some(mounted) = layout
            .mounts
            .iter()
            .flatten()
            .find(|mount| mount.instance == placement)
        else {
            continue;
        };
        let Some(assembly::Placement::FlexibleMount {
            instance,
            board,
            routes,
            ..
        }) = &candidate
        else {
            return Err(
                "A mounted capacitor requires a geometry candidate for its exact contacts.".into(),
            );
        };
        if instance != &placement
            || board != &mounted.board
            || mounted.contacts.len() != routes.len()
            || !mounted.contacts.iter().all(|binding| {
                replacement
                    .pin(binding.terminal.as_str())
                    .is_some_and(|terminal| {
                        routes.iter().any(|route| {
                            &route.terminal == terminal && route.contact == binding.contact
                        })
                    })
            })
        {
            return Err(
                "Replacement must preserve both exact board contacts and terminal order.".into(),
            );
        }
        candidate_used = true;
    }
    if let Some(candidate) = candidate {
        if !candidate_used {
            return Err("The mounted capacitor selection changed.".into());
        }
        assembly::place(
            document,
            schematic,
            source,
            catalog,
            &replacement.next.library.library.sha256,
            board,
            candidate,
        )?;
    }
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use cirnet_contracts_format_projection::ASSEMBLY_PHYSICAL_LINKS_EXTENSION;
    use serde_json::json;

    #[test]
    fn replacement_retains_existing_connectivity_and_opaque_link_properties() {
        let digest = Digest::of(b"catalog");
        let initial = json!({"component":CERAMIC,"revision":"r3","variant":"standard",
            "library":{"library":{"resource":LIBRARY,"sha256":digest},"version":"r1"}});
        let mut drawing = EngineeringDocument::Schematic(serde_json::from_value(json!({
            "sheets":[{"id":"main","name":"Main"}],
            "instances":[{"id":"C","reference":"C1","component":initial,
                "units":[{"id":"unit-0","sheet":"main","symbol":CERAMIC,"unit":"main","position_nm":[0,0],"orientation":"0"}],
                "parameters":[{"id":"capacitance","unit":"farad","value":0.000047}]}],
            "points":[{"id":"p1","sheet":"main","position_nm":[0,0],"kind":"pin",
                "pin":{"instance":"C","placement":"unit-0","symbol_pin":"A","logical_pin":"A"}},
                {"id":"p2","sheet":"main","position_nm":[1,1],"kind":"junction"}],
            "nets":[{"id":"n","points":["p1","p2"],"extensions":{"fixture.keep":[1,2]}}],
            "wires":[{"id":"w","sheet":"main","start":"p1","end":"p2","net":"n","bends_nm":[[5,6]]}]
        })).unwrap());
        let catalog: AuthoredLibrary = serde_json::from_value(json!({"library":{
            "namespace":LIBRARY,"version":"r1","name":"Standard","symbols":[],"footprints":[],
            "components":[{"id":ELECTROLYTIC,"revision":"r4","name":"Electrolytic","pins":[],"variants":[{"id":"standard",
                "units":[{"symbol":ELECTROLYTIC,"unit":"main","pins":[
                    {"logical_pin":"PLUS","symbol_pin":"PLUS"},{"logical_pin":"MINUS","symbol_pin":"MINUS"}]}]}]}]}})).unwrap();
        let EngineeringDocument::Schematic(before) = drawing.clone() else {
            unreachable!()
        };
        let id = |name| Id::new(name).unwrap();
        let replacement =
            replace_schematic(&mut drawing, &id("C"), &id("r4"), &catalog, &digest).unwrap();
        let EngineeringDocument::Schematic(after) = drawing else {
            unreachable!()
        };
        assert_eq!(after.instances[0].id, before.instances[0].id);
        assert_eq!(
            after.instances[0].parameters,
            before.instances[0].parameters
        );
        assert_eq!(
            after.points[0].pin.as_ref().unwrap().logical_pin.as_str(),
            "PLUS"
        );
        assert_eq!(after.points[0].id, before.points[0].id);
        assert_eq!(after.nets, before.nets);
        assert_eq!(after.wires, before.wires);

        let old_drawing = Digest::of(b"old drawing");
        let source = PinnedResource {
            resource: id("drawing"),
            sha256: Digest::of(b"new drawing"),
        };
        let properties = "eyJrZWVwIjpbMSwyXX0";
        let mut layout: Assembly = serde_json::from_value(json!({
            "name":"Layout",
            "instances":[{"id":"native-C","component":initial,"schematic":{
                "document":{"resource":"drawing","sha256":old_drawing},"instance":"C"},
                "transform":{"translation_mm":[1,2,3],"rotation_xyzw":[0,0,0,1],"scale":[1,1,1]}}],
            "extensions":{"fixture.keep":{"note":"unchanged"},(ASSEMBLY_PHYSICAL_LINKS_EXTENSION):[{
                "id":"link","start":{"kind":"port","instance":"native-C","port":"B"},
                "end":{"kind":"contact","board":"board","contact":"hole"},
                "properties_json":properties
            }]}
        }))
        .unwrap();
        let (changed, mapped) =
            repin_layout(&mut layout, &source, &old_drawing, &id("C"), &replacement).unwrap();
        assert!(changed);
        assert_eq!(mapped, [id("native-C")]);
        assert_eq!(layout.instances[0].transform.translation_mm, [1., 2., 3.]);
        assert_eq!(
            layout.instances[0].schematic.as_ref().unwrap().document,
            source
        );
        let extensions = layout.extensions.unwrap();
        let links = &extensions.values()[ASSEMBLY_PHYSICAL_LINKS_EXTENSION];
        assert_eq!(links[0]["start"]["port"], "MINUS");
        assert_eq!(
            links[0]["end"],
            json!({"kind":"contact","board":"board","contact":"hole"})
        );
        assert_eq!(links[0]["properties_json"], properties);
        assert_eq!(
            extensions.values()["fixture.keep"],
            json!({"note":"unchanged"})
        );
    }
}
