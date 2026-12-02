//! The local workbench grants access to one operator-selected native project.
#![forbid(unsafe_code)]

mod assembly;
mod capacitor;
mod design;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, FromRequest, Request as HttpRequest, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, Uri, header},
    response::{IntoResponse, Response},
    routing::post,
};
use cirnet_contracts_format_projection::{
    ImportBindings, ProjectedGraph, ProjectionInput, ProjectionResource, plan_schematic_import,
    project,
};
use cirnet_contracts_native::circuit_graph::PhysicalLink;
use cirnet_project_manager::{
    Command, LinkOwner, ProjectSession, ProjectionContext, ReadContext, Registration,
    format::{
        CodecRegistry, Digest, DocumentEntry, Limits, Link, Manifest, ProjectPath, Relationship,
        engineering::{EngineeringDocument, EngineeringSchema, Id, PinnedResource},
        package::Compression,
        transaction::{ChangeSet, ResourceWrite, WriteMode},
    },
};
use design::DesignEdit;
use rand::RngCore;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::BTreeMap, error::Error, fs::File, io::Cursor, ops::ControlFlow, path::PathBuf,
    sync::Arc, time::Duration,
};
use tokio::{net::TcpListener, sync::Semaphore, time::timeout};

const HOST: &str = "127.0.0.1:18173";
const PROJECT_BYTES: usize = 8_000_000;

struct Bridge {
    manifest: PathBuf,
    origin: HeaderValue,
    token: String,
    transactions: Arc<Semaphore>,
    standard_library: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Request {
    Create {
        project_id: String,
        name: String,
    },
    Open,
    Read {
        id: String,
    },
    ReadCatalog {
        id: String,
        basis: EditBasis,
    },
    Register {
        manifest_revision: Digest,
        documents: Vec<NativeDocument>,
    },
    InitializeStandard {
        manifest_revision: Digest,
    },
    CreateLibrary {
        id: Id,
        name: String,
        manifest_revision: Digest,
    },
    RemoveLibrary {
        id: String,
        basis: EditBasis,
    },
    LinkLibrary {
        id: String,
        library: String,
        attach: bool,
        basis: EditBasis,
    },
    Save {
        id: String,
        manifest_revision: Digest,
        document_revision: Digest,
        resource_revisions: BTreeMap<String, Digest>,
        contents: String,
    },
    EditDesign {
        id: String,
        basis: EditBasis,
        edit: DesignEdit,
    },
    AddPhysicalLink {
        id: String,
        schematic: String,
        basis: EditBasis,
        link: PhysicalLink,
        route: Option<design::JumperRoute>,
        replace_jumper: Option<Id>,
    },
    PlaceAssembly {
        id: String,
        schematic: String,
        basis: EditBasis,
        placement: assembly::Placement,
    },
    ReplaceCapacitor {
        id: String,
        schematic: String,
        basis: EditBasis,
        instance: Id,
        revision: Id,
        mount: Option<assembly::Placement>,
    },
    RestoreDesign {
        id: String,
        basis: EditBasis,
        contents: BTreeMap<String, String>,
    },
    Project {
        schematic: String,
        assembly: Option<String>,
        manifest_revision: Option<Digest>,
        document_revision: Option<Digest>,
    },
    ImportProjection {
        schematic: String,
        manifest_revision: Digest,
        document_revision: Digest,
        graph: String,
    },
    ExportPackage,
    VerifyPackage,
    RestorePackage,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EditBasis {
    manifest_revision: Digest,
    document_revision: Digest,
    resource_revisions: BTreeMap<String, Digest>,
}

fn outdated() -> Failure {
    Failure(
        StatusCode::CONFLICT,
        "The native project has a newer revision.".into(),
    )
}

impl EditBasis {
    fn check(&self, id: &str, context: &ReadContext) -> Result<(), Failure> {
        if &self.manifest_revision != context.manifest_revision()
            || context.resource_revision(id) != Some(&self.document_revision)
            || context.resource_revisions().len() != self.resource_revisions.len()
            || context
                .resource_revisions()
                .any(|(id, value)| self.resource_revisions.get(id) != Some(value))
        {
            return Err(outdated());
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NativeDocument {
    entry: DocumentEntry,
    contents: String,
}

struct Failure(StatusCode, String);
type Outcome = Result<Value, Failure>;

fn validation(error: impl std::fmt::Display) -> Failure {
    Failure(StatusCode::UNPROCESSABLE_ENTITY, error.to_string())
}

fn summary(session: &ProjectSession) -> Value {
    json!({
        "project_id": session.manifest().project_id,
        "name": session.manifest().name,
        "manifest_revision": session.content_revision(),
        "documents": session.manifest().documents.iter().map(|entry| json!({
            "id": entry.id, "kind": entry.kind, "title": entry.title, "links": entry.links,
        })).collect::<Vec<_>>(),
    })
}

fn workspace_summary(bridge: &Bridge, session: &ProjectSession) -> Value {
    let mut result = summary(session);
    result["recovery_scope"] = json!(Digest::of(bridge.manifest.as_os_str().as_encoded_bytes()));
    result["standard_library_available"] =
        json!(bridge.standard_library.is_some() && session.manifest().documents.is_empty());
    result
}

fn standard_documents(library: &str) -> Result<Vec<NativeDocument>, Failure> {
    let document = |id, kind, schema_version, path, links, contents| {
        serde_json::from_value(json!({
            "entry": { "id": id, "kind": kind, "schema_version": schema_version, "path": path, "links": links },
            "contents": contents
        }))
        .map_err(validation)
    };
    let envelope = |id, kind, schema_version, payload| {
        json!({
            "format": "cirnet.document", "format_version": "1.0", "id": id, "kind": kind,
            "schema_version": schema_version, "extensions": {}, "payload": payload
        })
        .to_string()
    };
    let schematic = envelope(
        "schematic",
        "schematic",
        "cirnet-schematic-1.1",
        json!({ "schematic": {
            "sheets": [{"id":"main","name":"Main"}], "instances": [], "points": [], "nets": [], "wires": []
        } }),
    );
    let assembly = envelope(
        "assembly",
        "assembly",
        "cirnet-assembly-1.1",
        json!({ "assembly": { "name": "Assembly", "instances": [] } }),
    );
    Ok(vec![
        document(
            "cirnet-standard",
            "library",
            "cirnet-library-1.1",
            "cirnet-standard.cirlib",
            json!([]),
            library,
        )?,
        document(
            "schematic",
            "schematic",
            "cirnet-schematic-1.1",
            "schematic.cirsch",
            json!([{"relationship":"library","target":"cirnet-standard"}]),
            &schematic,
        )?,
        document(
            "assembly",
            "assembly",
            "cirnet-assembly-1.1",
            "assembly.cir3d",
            json!([{"relationship":"library","target":"cirnet-standard"},{"relationship":"reference","target":"schematic"}]),
            &assembly,
        )?,
    ])
}

fn register_documents(
    session: &mut ProjectSession,
    documents: Vec<NativeDocument>,
    codecs: &CodecRegistry,
) -> Result<(), Failure> {
    let entries = documents
        .into_iter()
        .map(|document| Registration::Document {
            entry: document.entry,
            bytes: Box::new(Cursor::new(document.contents.into_bytes())),
        })
        .collect();
    let basis = current_resources(session).map_err(validation)?;
    let command = session
        .prepare(Command::RegisterBatch { entries }, &basis)
        .map_err(validation)?;
    session.execute(command, codecs).map_err(validation)?;
    Ok(())
}

fn current_resources(
    session: &ProjectSession,
) -> cirnet_project_manager::Result<cirnet_project_manager::ReadContext> {
    let ids = session
        .manifest()
        .documents
        .iter()
        .map(|entry| entry.id.as_str())
        .chain(
            session
                .manifest()
                .assets
                .iter()
                .map(|entry| entry.id.as_str()),
        )
        .collect::<Vec<_>>();
    session.read_revisions(&ids)
}

fn library_entry<'a>(session: &'a ProjectSession, id: &str) -> Result<&'a DocumentEntry, Failure> {
    session
        .manifest()
        .documents
        .iter()
        .find(|entry| {
            entry.id == id
                && matches!(
                    EngineeringSchema::for_entry(entry),
                    Some(EngineeringSchema::LibraryV1 | EngineeringSchema::LibraryV1_1)
                )
        })
        .ok_or_else(|| validation("Select a native library resource."))
}

fn read_document(session: &ProjectSession, id: &str) -> Outcome {
    let context = session.read_set(&[id]).map_err(validation)?;
    let document = context
        .document(id)
        .ok_or_else(|| validation("Document unavailable."))?;
    let resources = current_resources(session).map_err(validation)?;
    session.validate_read_set(&context).map_err(validation)?;
    let entry = session
        .manifest()
        .documents
        .iter()
        .find(|entry| entry.id == id)
        .ok_or_else(|| validation("Document unavailable."))?;
    let mut result = json!({
        "manifest_revision": context.manifest_revision(),
        "document_revision": document.revision,
        "resource_revisions": resources.resource_revisions().collect::<BTreeMap<_, _>>(),
        "contents": std::str::from_utf8(&document.bytes).map_err(validation)?,
    });
    if design::supports(entry) {
        let (design, _) = EngineeringDocument::decode(entry, &document.bytes, session.limits())
            .map_err(validation)?;
        result["design"] = design::view(&design).map_err(validation)?;
    }
    Ok(result)
}

fn read_catalog(session: &ProjectSession, entry: &DocumentEntry, basis: &ReadContext) -> Outcome {
    let libraries = entry
        .links
        .iter()
        .filter(|link| link.relationship == Relationship::Library)
        .map(|link| link.target.as_str())
        .collect::<Vec<_>>();
    let snapshot = session
        .read_set_with_buffer_limit(&libraries, PROJECT_BYTES as u64)
        .map_err(validation)?;
    let mut variants = Vec::new();
    let mut boards = Vec::new();
    for library in libraries {
        let entry = session
            .manifest()
            .documents
            .iter()
            .find(|entry| entry.id == library)
            .ok_or_else(|| validation("Library unavailable."))?;
        let source = snapshot
            .document(library)
            .ok_or_else(|| validation("Library unavailable."))?;
        if basis.resource_revision(library) != Some(&source.revision) {
            return Err(outdated());
        }
        let (document, _) = EngineeringDocument::decode(entry, &source.bytes, session.limits())
            .map_err(validation)?;
        let catalog =
            design::library(&document).ok_or_else(|| validation("Library unavailable."))?;
        if let EngineeringDocument::AuthoredLibrary(authored) = &document {
            for board in authored.boards.iter().flatten() {
                boards.push(
                    json!({"library": library, "board": board.id, "revision": board.revision,
                        "contacts": board.contacts.iter().map(|contact| &contact.id).collect::<Vec<_>>(),
                        "catalog_contacts": board.extensions.as_ref()
                            .and_then(|extensions| extensions.values().get("cirnet.catalog-board"))
                            .and_then(|value| value.get("contact_ids"))}),
                );
            }
        }
        for component in &catalog.components {
            use cirnet_project_manager::format::engineering::{SignalDirection, SignalDomain};
            let authored = match &document {
                EngineeringDocument::AuthoredLibrary(authored) => Some(authored),
                _ => None,
            };
            let inputs = authored
                .into_iter()
                .flat_map(|source| source.ports.iter().flatten())
                .filter(|ports| {
                    ports.component == component.id && ports.revision == component.revision
                })
                .flat_map(|ports| &ports.ports)
                .filter(|port| {
                    port.width == 1
                        && port.domain == Some(SignalDomain::Digital)
                        && port.direction != SignalDirection::Output
                })
                .map(|port| &port.pin)
                .collect::<Vec<_>>();
            let controls = authored
                .into_iter()
                .flat_map(|source| source.controls.iter().flatten())
                .filter(|controls| {
                    controls.component == component.id && controls.revision == component.revision
                })
                .flat_map(|controls| &controls.controls)
                .collect::<Vec<_>>();
            for variant in component
                .variants
                .iter()
                .filter(|variant| !variant.units.is_empty())
            {
                variants.push(json!({
                    "library": library, "component": component.id, "revision": component.revision,
                    "variant": variant.id, "name": component.name, "library_name": catalog.name,
                    "inputs": inputs, "controls": controls,
                    "catalog_type": component.extensions.as_ref()
                        .and_then(|extensions| extensions.values().get("cirnet.catalog-type"))
                        .and_then(|identity| identity.get("type")),
                }));
            }
        }
    }
    session.validate_read_set(basis).map_err(validation)?;
    Ok(json!({"variants": variants, "boards": boards}))
}

fn save_document(
    session: &mut ProjectSession,
    id: String,
    bytes: Vec<u8>,
    basis: &ReadContext,
    codecs: &CodecRegistry,
) -> Result<(), Failure> {
    let entry = session
        .manifest()
        .documents
        .iter()
        .find(|entry| entry.id == id)
        .ok_or_else(|| validation("Document unavailable."))?;
    if matches!(
        EngineeringSchema::for_entry(entry),
        Some(EngineeringSchema::SchematicV1 | EngineeringSchema::SchematicV1_1)
    ) {
        let old_revision = basis
            .resource_revision(&id)
            .ok_or_else(|| validation("Document revision unavailable."))?;
        let new_revision = Digest::of(&bytes);
        let assemblies = session
            .manifest()
            .documents
            .iter()
            .filter(|entry| {
                matches!(
                    EngineeringSchema::for_entry(entry),
                    Some(EngineeringSchema::AssemblyV1 | EngineeringSchema::AssemblyV1_1)
                ) && entry
                    .links
                    .iter()
                    .any(|link| link.relationship == Relationship::Reference && link.target == id)
            })
            .collect::<Vec<_>>();
        if old_revision != &new_revision && !assemblies.is_empty() {
            let ids = assemblies
                .iter()
                .map(|entry| entry.id.as_str())
                .collect::<Vec<_>>();
            let snapshots = session
                .read_set_with_buffer_limit(&ids, PROJECT_BYTES as u64)
                .map_err(validation)?;
            let mut replacements = BTreeMap::new();
            for assembly in assemblies {
                let snapshot = snapshots
                    .document(&assembly.id)
                    .ok_or_else(|| validation("Dependent assembly unavailable."))?;
                if basis.resource_revision(&assembly.id) != Some(&snapshot.revision) {
                    return Err(outdated());
                }
                let (mut document, extensions) =
                    EngineeringDocument::decode(assembly, &snapshot.bytes, session.limits())
                        .map_err(validation)?;
                let placements = match &mut document {
                    EngineeringDocument::Assembly(layout) => &mut layout.instances,
                    EngineeringDocument::AuthoredAssembly(layout) => &mut layout.assembly.instances,
                    _ => unreachable!("assembly schema checked above"),
                };
                let mut updated = false;
                for pin in placements
                    .iter_mut()
                    .filter_map(|part| part.schematic.as_mut())
                {
                    if pin.document.resource.as_str() == id {
                        if &pin.document.sha256 != old_revision {
                            return Err(outdated());
                        }
                        pin.document.sha256 = new_revision.clone();
                        updated = true;
                    }
                }
                if updated {
                    let bytes = document
                        .encode(assembly, extensions, session.limits())
                        .map_err(validation)?;
                    replacements.insert(assembly.id.clone(), bytes);
                }
            }
            if !replacements.is_empty() {
                replacements.insert(id, bytes);
                return write_design_batch(session, basis, codecs, replacements);
            }
        }
    }
    let command = session
        .prepare(
            Command::SaveDocument {
                id,
                bytes: Box::new(Cursor::new(bytes)),
            },
            basis,
        )
        .map_err(validation)?;
    session.execute(command, codecs).map_err(validation)?;
    Ok(())
}

fn write_design_batch(
    session: &mut ProjectSession,
    basis: &ReadContext,
    codecs: &CodecRegistry,
    replacements: BTreeMap<String, Vec<u8>>,
) -> Result<(), Failure> {
    let mut changes = ChangeSet::new(basis.manifest_revision().clone());
    let mut next = session.manifest().clone();
    for (id, bytes) in replacements {
        let document = next
            .documents
            .iter_mut()
            .find(|entry| entry.id == id)
            .ok_or_else(|| validation("Document unavailable."))?;
        // Publish the manifest only after staging all immutable resource bytes.
        let suffix = document
            .path
            .extension()
            .ok_or_else(|| validation("Document path has no extension."))?;
        let mut nonce = [0; 16];
        rand::thread_rng().fill_bytes(&mut nonce);
        let nonce: String = nonce.iter().map(|byte| format!("{byte:02x}")).collect();
        document.path =
            ProjectPath::new(format!("revision-{nonce}.{suffix}")).map_err(validation)?;
        changes.write(ResourceWrite::new(
            &id,
            document.path.clone(),
            WriteMode::Replace,
            Cursor::new(bytes),
        ));
    }
    changes.set_manifest(next);
    session
        .apply_changes(changes, basis, codecs)
        .map_err(validation)?;
    Ok(())
}

fn project_snapshot(
    context: &ProjectionContext<'_>,
    schematic: &str,
    assembly: Option<&str>,
    replacement: Option<(&str, &[u8], &Digest)>,
) -> Result<ProjectedGraph, Failure> {
    project_with_overrides(context, schematic, assembly, replacement.as_slice())
}

fn project_with_overrides(
    context: &ProjectionContext<'_>,
    schematic: &str,
    assembly: Option<&str>,
    replacements: &[(&str, &[u8], &Digest)],
) -> Result<ProjectedGraph, Failure> {
    let resources = context
        .resource_revisions()
        .map(|(id, revision)| {
            if let Some((_, data, digest)) =
                replacements.iter().find(|(selected, _, _)| id == *selected)
            {
                ProjectionResource {
                    id,
                    revision: digest,
                    document: Some(data),
                }
            } else {
                ProjectionResource {
                    id,
                    revision,
                    document: context
                        .document(id)
                        .map(|snapshot| snapshot.bytes.as_slice()),
                }
            }
        })
        .collect::<Vec<_>>();
    project(ProjectionInput {
        manifest: context.manifest(),
        manifest_revision: context.read_context().manifest_revision(),
        circuit_id: schematic,
        schematic,
        assembly,
        resources: &resources,
        limits: context.limits(),
    })
    .map_err(validation)
}

fn design_resource(
    session: &ProjectSession,
    basis: &ReadContext,
    id: &str,
) -> Result<
    (
        EngineeringDocument,
        cirnet_project_manager::format::Extensions,
        Digest,
    ),
    Failure,
> {
    let entry = session
        .manifest()
        .documents
        .iter()
        .find(|entry| entry.id == id)
        .ok_or_else(|| validation("Native design resource unavailable."))?;
    let snapshot = session.read_document(id).map_err(validation)?;
    if basis.resource_revision(id) != Some(&snapshot.revision) {
        return Err(outdated());
    }
    let (document, extensions) =
        EngineeringDocument::decode(entry, &snapshot.bytes, session.limits())
            .map_err(validation)?;
    Ok((document, extensions, snapshot.revision))
}

fn encode_design(
    session: &ProjectSession,
    id: &str,
    document: EngineeringDocument,
    extensions: cirnet_project_manager::format::Extensions,
) -> Result<Vec<u8>, Failure> {
    let entry = session
        .manifest()
        .documents
        .iter()
        .find(|entry| entry.id == id)
        .ok_or_else(|| validation("Native design resource unavailable."))?;
    document
        .encode(entry, extensions, session.limits())
        .map_err(validation)
}

fn replace_capacitor(
    session: &ProjectSession,
    basis: &ReadContext,
    assembly_id: &str,
    schematic_id: &str,
    instance: &Id,
    revision: &Id,
    candidate: Option<assembly::Placement>,
) -> Result<BTreeMap<String, Vec<u8>>, Failure> {
    let (catalog, _, catalog_digest) = design_resource(session, basis, capacitor::LIBRARY)?;
    let EngineeringDocument::AuthoredLibrary(catalog) = catalog else {
        return Err(validation(
            "Replacement requires the linked standard library 1.1.",
        ));
    };
    let (mut drawing, extensions, old_drawing) = design_resource(session, basis, schematic_id)?;
    let replacement =
        capacitor::replace_schematic(&mut drawing, instance, revision, &catalog, &catalog_digest)
            .map_err(validation)?;
    let entry = session
        .manifest()
        .documents
        .iter()
        .find(|entry| entry.id == schematic_id)
        .ok_or_else(|| validation("Native schematic unavailable."))?;
    let drawing_bytes = drawing
        .encode(entry, extensions, session.limits())
        .map_err(validation)?;
    let pin = PinnedResource {
        resource: Id::new(schematic_id).map_err(validation)?,
        sha256: Digest::of(&drawing_bytes),
    };
    let mut candidate = candidate;
    let mut changed = BTreeMap::from([(schematic_id.to_owned(), drawing_bytes)]);
    for entry in session.manifest().documents.iter().filter(|entry| {
        entry.kind == "assembly"
            && entry.links.iter().any(|link| {
                link.relationship == Relationship::Reference && link.target == schematic_id
            })
    }) {
        let id = entry.id.as_str();
        let (mut layout, extensions, _) = design_resource(session, basis, id)?;
        let mount = (id == assembly_id).then(|| candidate.take()).flatten();
        let board = mount
            .as_ref()
            .map(|mount| assembly::mounting_board(mount, &layout))
            .transpose()
            .map_err(validation)?
            .flatten()
            .map(|board| {
                let (catalog, _, digest) =
                    design_resource(session, basis, board.library.library.resource.as_str())?;
                let EngineeringDocument::AuthoredLibrary(catalog) = catalog else {
                    return Err(validation("Mounting requires the exact board library 1.1."));
                };
                if digest != board.library.library.sha256
                    || catalog.library.version != board.library.version
                {
                    return Err(outdated());
                }
                catalog
                    .boards
                    .into_iter()
                    .flatten()
                    .find(|definition| {
                        definition.id == board.board && definition.revision == board.revision
                    })
                    .ok_or_else(|| validation("Mounting board revision unavailable."))
            })
            .transpose()?;
        if capacitor::replace_assembly(
            &mut layout,
            &drawing,
            pin.clone(),
            &old_drawing,
            instance,
            &replacement,
            &catalog,
            board.as_ref(),
            mount,
        )
        .map_err(validation)?
        {
            changed.insert(
                id.to_owned(),
                encode_design(session, id, layout, extensions)?,
            );
        }
    }
    if !changed.contains_key(assembly_id) || candidate.is_some() {
        return Err(validation(
            "Select an assembly linked to the capacitor schematic.",
        ));
    }
    let digests: BTreeMap<_, _> = changed
        .iter()
        .map(|(id, bytes)| (id, Digest::of(bytes)))
        .collect();
    let overrides = changed
        .iter()
        .map(|(id, bytes)| (id.as_str(), bytes.as_slice(), &digests[id]))
        .collect::<Vec<_>>();
    for id in changed.keys().filter(|id| *id != schematic_id) {
        let context = session
            .read_projection_context(&[schematic_id, id], PROJECT_BYTES as u64)
            .map_err(validation)?;
        project_with_overrides(&context, schematic_id, Some(id), &overrides)?;
    }
    Ok(changed)
}

fn write_history_batch(
    session: &mut ProjectSession,
    basis: &ReadContext,
    codecs: &CodecRegistry,
    id: &str,
    changes: BTreeMap<String, Vec<u8>>,
) -> Outcome {
    if changes.len() < 2
        || !changes.contains_key(id)
        || changes.values().map(Vec::len).sum::<usize>() > PROJECT_BYTES
    {
        return Err(validation(
            "A native design transaction requires its selected resource and bounded dependency contents.",
        ));
    }
    for resource in changes.keys() {
        if !session
            .manifest()
            .documents
            .iter()
            .any(|entry| entry.id == *resource && design::supports(entry))
        {
            return Err(validation(
                "Only native schematic and assembly documents can be restored in a graphical transaction.",
            ));
        }
    }
    let ids: Vec<_> = changes.keys().map(String::as_str).collect();
    let snapshot = session
        .read_set_with_buffer_limit(&ids, PROJECT_BYTES as u64)
        .map_err(validation)?;
    let history = ids
        .into_iter()
        .map(|resource| {
            let source = snapshot
                .document(resource)
                .ok_or_else(|| validation("A graphical resource became unavailable."))?;
            if basis.resource_revision(resource) != Some(&source.revision) {
                return Err(outdated());
            }
            Ok((
                resource.to_owned(),
                std::str::from_utf8(&source.bytes)
                    .map_err(validation)?
                    .to_owned(),
            ))
        })
        .collect::<Result<BTreeMap<_, _>, Failure>>()?;
    write_design_batch(session, basis, codecs, changes)?;
    Ok(json!({"project":summary(session),"document":read_document(session, id)?,"history":history}))
}

fn native_command(bridge: &Bridge, request: Request) -> Outcome {
    let limits = Limits::default();
    if let Request::Create { project_id, name } = request {
        let manifest = Manifest::new(&project_id, &name, vec!["electronics".into()]);
        let created =
            ProjectSession::create(&bridge.manifest, manifest, limits).map_err(validation)?;
        return Ok(workspace_summary(bridge, &created));
    }
    let mut session = ProjectSession::open(&bridge.manifest, limits).map_err(validation)?;
    let codecs = CodecRegistry::new();
    match request {
        Request::Create { .. } => unreachable!(),
        Request::Open => Ok(workspace_summary(bridge, &session)),
        Request::Read { id } => read_document(&session, &id),
        Request::ReadCatalog {
            id,
            basis: expected,
        } => {
            let basis = current_resources(&session).map_err(validation)?;
            expected.check(&id, &basis)?;
            let entry = session
                .manifest()
                .documents
                .iter()
                .find(|entry| entry.id == id)
                .ok_or_else(|| validation("Schematic unavailable."))?;
            read_catalog(&session, entry, &basis)
        }
        Request::Register {
            manifest_revision,
            documents,
        } => {
            if &manifest_revision != session.content_revision() {
                return Err(outdated());
            }
            register_documents(&mut session, documents, &codecs)?;
            Ok(workspace_summary(bridge, &session))
        }
        Request::InitializeStandard { manifest_revision } => {
            if &manifest_revision != session.content_revision() {
                return Err(outdated());
            }
            let library = bridge
                .standard_library
                .as_deref()
                .ok_or_else(|| validation("No standard catalog was selected."))?;
            if !session.manifest().documents.is_empty() {
                return Err(validation("Standard documents require an empty project."));
            }
            register_documents(&mut session, standard_documents(library)?, &codecs)?;
            Ok(workspace_summary(bridge, &session))
        }
        Request::CreateLibrary {
            id,
            name,
            manifest_revision,
        } => {
            if &manifest_revision != session.content_revision() {
                return Err(outdated());
            }
            let suffix = rand::thread_rng().next_u64();
            let contents = json!({
                "format": "cirnet.document", "format_version": "1.0", "id": id,
                "kind": "library", "schema_version": "cirnet-library-1.1",
                "extensions": {}, "payload": {"library": {
                    "namespace": id, "name": name, "version": "r1", "components": [], "symbols": [], "footprints": []
                }}
            }).to_string();
            let document = serde_json::from_value(json!({
                "entry": {"id": id, "kind": "library", "schema_version": "cirnet-library-1.1",
                    "title": name, "path": format!("{id}.{suffix:016x}.cirlib"), "links": []},
                "contents": contents
            }))
            .map_err(validation)?;
            register_documents(&mut session, vec![document], &codecs)?;
            Ok(workspace_summary(bridge, &session))
        }
        Request::RemoveLibrary {
            id,
            basis: expected,
        } => {
            let basis = current_resources(&session).map_err(validation)?;
            expected.check(&id, &basis)?;
            library_entry(&session, &id)?;
            let command = session
                .prepare(Command::Remove { id }, &basis)
                .map_err(validation)?;
            session.execute(command, &codecs).map_err(validation)?;
            Ok(workspace_summary(bridge, &session))
        }
        Request::LinkLibrary {
            id,
            library,
            attach,
            basis: expected,
        } => {
            let basis = current_resources(&session).map_err(validation)?;
            expected.check(&id, &basis)?;
            library_entry(&session, &library)?;
            if !session.manifest().documents.iter().any(|entry| {
                entry.id == id
                    && matches!(
                        EngineeringSchema::for_entry(entry),
                        Some(
                            EngineeringSchema::SchematicV1
                                | EngineeringSchema::SchematicV1_1
                                | EngineeringSchema::AssemblyV1
                                | EngineeringSchema::AssemblyV1_1
                        )
                    )
            }) {
                return Err(validation(
                    "Select a schematic or assembly for the library link.",
                ));
            }
            let owner = LinkOwner::Document(id);
            let link = Link {
                relationship: Relationship::Library,
                target: library,
            };
            let action = if attach {
                Command::Attach { owner, link }
            } else {
                Command::Detach { owner, link }
            };
            let command = session.prepare(action, &basis).map_err(validation)?;
            session.execute(command, &codecs).map_err(validation)?;
            Ok(workspace_summary(bridge, &session))
        }
        Request::Save {
            id,
            manifest_revision,
            document_revision,
            resource_revisions,
            contents,
        } => {
            let basis = current_resources(&session).map_err(validation)?;
            EditBasis {
                manifest_revision,
                document_revision,
                resource_revisions,
            }
            .check(&id, &basis)?;
            save_document(&mut session, id, contents.into_bytes(), &basis, &codecs)?;
            Ok(summary(&session))
        }
        Request::EditDesign {
            id,
            basis: expected,
            edit,
        } => {
            let basis = current_resources(&session).map_err(validation)?;
            expected.check(&id, &basis)?;
            let context = session.read_set(&[&id]).map_err(validation)?;
            let document = context
                .document(&id)
                .ok_or_else(|| validation("Document unavailable."))?;
            if document.revision != expected.document_revision {
                return Err(outdated());
            }
            let entry = session
                .manifest()
                .documents
                .iter()
                .find(|entry| entry.id == id)
                .ok_or_else(|| validation("Document unavailable."))?;
            let (mut design, extensions) =
                EngineeringDocument::decode(entry, &document.bytes, &limits).map_err(validation)?;
            let projection = match &edit {
                DesignEdit::CopyAssemblySelection {
                    links, schematic, ..
                } if !links.is_empty() => Some(
                    schematic
                        .as_ref()
                        .ok_or_else(|| {
                            validation(
                                "A linked schematic is required to copy physical connections.",
                            )
                        })?
                        .clone(),
                ),
                _ => None,
            };
            match edit {
                DesignEdit::PlaceComponent { placement } => {
                    let library = placement.library.as_str();
                    if !entry.links.iter().any(|link| {
                        link.relationship == Relationship::Library && link.target == library
                    }) {
                        return Err(validation(
                            "Link the selected library to this schematic first.",
                        ));
                    }
                    let library_entry = session
                        .manifest()
                        .documents
                        .iter()
                        .find(|entry| entry.id == library)
                        .ok_or_else(|| validation("Library unavailable."))?;
                    let library = session.read_document(library).map_err(validation)?;
                    if basis.resource_revision(placement.library.as_str())
                        != Some(&library.revision)
                    {
                        return Err(outdated());
                    }
                    let (catalog, _) =
                        EngineeringDocument::decode(library_entry, &library.bytes, &limits)
                            .map_err(validation)?;
                    design::place_component(&mut design, &catalog, &library.revision, placement)
                        .map_err(validation)?;
                }
                edit => edit.apply(&mut design).map_err(validation)?,
            }
            let bytes = design
                .encode(entry, extensions, &limits)
                .map_err(validation)?;
            if let Some(schematic) = projection {
                let context = session
                    .read_projection_context(&[schematic.as_str(), &id], PROJECT_BYTES as u64)
                    .map_err(validation)?;
                project_snapshot(
                    &context,
                    schematic.as_str(),
                    Some(&id),
                    Some((&id, &bytes, &Digest::of(&bytes))),
                )?;
            }
            save_document(&mut session, id.clone(), bytes, &basis, &codecs)?;
            Ok(json!({"project": summary(&session), "document": read_document(&session, &id)?}))
        }
        Request::AddPhysicalLink {
            id,
            schematic,
            basis: expected,
            link,
            route,
            replace_jumper,
        } => {
            let basis = current_resources(&session).map_err(validation)?;
            expected.check(&id, &basis)?;
            let bytes = {
                let context = session
                    .read_projection_context(&[&schematic, &id], PROJECT_BYTES as u64)
                    .map_err(validation)?;
                let (entry, original) = context
                    .engineering_documents()
                    .find(|(entry, _)| entry.id == id)
                    .ok_or_else(|| validation("Assembly unavailable."))?;
                if original.revision != expected.document_revision {
                    return Err(outdated());
                }
                let (mut design, extensions) =
                    EngineeringDocument::decode(entry, &original.bytes, &limits)
                        .map_err(validation)?;
                design::add_physical_link(&mut design, link, route, replace_jumper)
                    .map_err(validation)?;
                let bytes = design
                    .encode(entry, extensions, &limits)
                    .map_err(validation)?;
                project_snapshot(
                    &context,
                    &schematic,
                    Some(&id),
                    Some((&id, &bytes, &Digest::of(&bytes))),
                )?;
                bytes
            };
            save_document(&mut session, id.clone(), bytes, &basis, &codecs)?;
            Ok(json!({"project": summary(&session), "document": read_document(&session, &id)?}))
        }
        Request::ReplaceCapacitor {
            id,
            schematic,
            basis: expected,
            instance,
            revision,
            mount,
        } => {
            let basis = current_resources(&session).map_err(validation)?;
            expected.check(&id, &basis)?;
            let candidate = replace_capacitor(
                &session, &basis, &id, &schematic, &instance, &revision, mount,
            )?;
            write_history_batch(&mut session, &basis, &codecs, &id, candidate)
        }
        Request::RestoreDesign {
            id,
            basis: expected,
            contents,
        } => {
            let basis = current_resources(&session).map_err(validation)?;
            expected.check(&id, &basis)?;
            write_history_batch(
                &mut session,
                &basis,
                &codecs,
                &id,
                contents
                    .into_iter()
                    .map(|(id, contents)| (id, contents.into_bytes()))
                    .collect(),
            )
        }
        Request::PlaceAssembly {
            id,
            schematic,
            basis: expected,
            placement,
        } => {
            let basis = current_resources(&session).map_err(validation)?;
            expected.check(&id, &basis)?;
            let bytes = {
                let context = session
                    .read_projection_context(&[&schematic, &id], PROJECT_BYTES as u64)
                    .map_err(validation)?;
                let lookup = |key: &str| {
                    context
                        .engineering_documents()
                        .find(|(entry, _)| entry.id == key)
                        .ok_or_else(|| validation("Native assembly dependency unavailable."))
                };
                let (drawing, source) = lookup(&schematic)?;
                let (drawing, _) = EngineeringDocument::decode(drawing, &source.bytes, &limits)
                    .map_err(validation)?;
                let (entry, original) = lookup(&id)?;
                let (mut authored, extensions) =
                    EngineeringDocument::decode(entry, &original.bytes, &limits)
                        .map_err(validation)?;
                let library = assembly::source_library(&placement, &drawing, &authored)
                    .map_err(validation)?;
                let (library_entry, library_source) = lookup(library.as_str())?;
                let (library, _) =
                    EngineeringDocument::decode(library_entry, &library_source.bytes, &limits)
                        .map_err(validation)?;
                let EngineeringDocument::AuthoredLibrary(library) = library else {
                    return Err(validation("Select a native library 1.1."));
                };
                let board = assembly::mounting_board(&placement, &authored)
                    .map_err(validation)?
                    .map(|reference| {
                        let (entry, source) = lookup(reference.library.library.resource.as_str())?;
                        if source.revision != reference.library.library.sha256 {
                            return Err(outdated());
                        }
                        let (document, _) =
                            EngineeringDocument::decode(entry, &source.bytes, &limits)
                                .map_err(validation)?;
                        let EngineeringDocument::AuthoredLibrary(catalog) = document else {
                            return Err(validation("Select a native board library 1.1."));
                        };
                        if catalog.library.version != reference.library.version {
                            return Err(outdated());
                        }
                        catalog
                            .boards
                            .into_iter()
                            .flatten()
                            .find(|board| {
                                board.id == reference.board && board.revision == reference.revision
                            })
                            .ok_or_else(|| validation("Select an exact authored board revision."))
                    })
                    .transpose()?;
                let drawing_pin = PinnedResource {
                    resource: Id::new(&schematic).map_err(validation)?,
                    sha256: source.revision.clone(),
                };
                assembly::place(
                    &mut authored,
                    &drawing,
                    drawing_pin,
                    &library,
                    &library_source.revision,
                    board.as_ref(),
                    placement,
                )
                .map_err(validation)?;
                let bytes = authored
                    .encode(entry, extensions, &limits)
                    .map_err(validation)?;
                project_snapshot(
                    &context,
                    &schematic,
                    Some(&id),
                    Some((&id, &bytes, &Digest::of(&bytes))),
                )?;
                bytes
            };
            save_document(&mut session, id.clone(), bytes, &basis, &codecs)?;
            Ok(json!({"project": summary(&session), "document": read_document(&session, &id)?}))
        }
        Request::Project {
            schematic,
            assembly,
            manifest_revision,
            document_revision,
        } => {
            let mut roots = vec![schematic.as_str()];
            roots.extend(assembly.as_deref());
            let context = session
                .read_projection_context(&roots, PROJECT_BYTES as u64)
                .map_err(validation)?;
            if manifest_revision
                .as_ref()
                .is_some_and(|revision| revision != context.read_context().manifest_revision())
                || document_revision.as_ref().is_some_and(|revision| {
                    context.read_context().resource_revision(&schematic) != Some(revision)
                })
            {
                return Err(outdated());
            }
            let projected = project_snapshot(&context, &schematic, assembly.as_deref(), None)?;
            let bytes = projected.graph.to_bytes().map_err(validation)?;
            Ok(json!({ "graph": std::str::from_utf8(&bytes).map_err(validation)? }))
        }
        Request::ImportProjection {
            schematic,
            manifest_revision,
            document_revision,
            graph,
        } => {
            let (bytes, basis) = {
                let context = session
                    .read_projection_context(&[&schematic], PROJECT_BYTES as u64)
                    .map_err(validation)?;
                let (entry, document) = context
                    .engineering_documents()
                    .find(|(entry, _)| entry.id == schematic)
                    .ok_or_else(|| validation("Schematic unavailable."))?;
                if context.read_context().manifest_revision() != &manifest_revision
                    || document.revision != document_revision
                {
                    return Err(outdated());
                }
                let imported = plan_schematic_import(
                    graph.as_bytes(),
                    entry,
                    &document.bytes,
                    &ImportBindings::default(),
                    context.limits(),
                )
                .map_err(validation)?;
                let basis = current_resources(&session).map_err(validation)?;
                session
                    .validate_read_set(context.read_context())
                    .map_err(validation)?;
                (imported.bytes, basis)
            };
            save_document(&mut session, schematic, bytes, &basis, &codecs)?;
            Ok(summary(&session))
        }
        Request::ExportPackage => {
            let path = bridge.manifest.with_extension("cirpkg");
            session
                .export_package(&path, Compression::Deflate)
                .map_err(validation)?;
            Ok(json!({ "file": path }))
        }
        action @ (Request::VerifyPackage | Request::RestorePackage) => {
            let path = bridge.manifest.with_extension("cirpkg");
            if !path.symlink_metadata().map_err(validation)?.is_file() {
                return Err(validation("Select a regular project package."));
            }
            let input = File::open(&path).map_err(validation)?;
            if matches!(action, Request::VerifyPackage) {
                let selected = ProjectSession::verify_package(input, limits).map_err(validation)?;
                return Ok(json!({ "project_id": selected.project_id, "file": path }));
            }
            let destination = bridge.manifest.with_extension("restored");
            if destination.symlink_metadata().is_ok() {
                return Err(validation("The restore destination already exists."));
            }
            let parent = path
                .parent()
                .ok_or_else(|| validation("Missing project root."))?;
            let mut checked =
                ProjectSession::verify_import(input, parent, limits).map_err(validation)?;
            let imported = checked
                .publish(&destination, |_| ControlFlow::Continue(()))
                .map_err(validation)?;
            Ok(
                json!({ "project_id": imported.session.manifest().project_id, "directory": destination }),
            )
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn an_authored_schematic_edit_updates_dependent_assembly_pins_atomically() {
        let directory = std::env::temp_dir().join(format!(
            "cirnet-native-edit-{}-{}",
            std::process::id(),
            rand::thread_rng().next_u64()
        ));
        fs::create_dir(&directory).unwrap();
        struct Scratch(PathBuf);
        impl Drop for Scratch {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
        let _scratch = Scratch(directory.clone());
        let bridge = Bridge {
            manifest: directory.join("project.cirproj"),
            origin: HeaderValue::from_static("http://127.0.0.1:14173"),
            token: String::new(),
            transactions: Arc::new(Semaphore::new(1)),
            standard_library: None,
        };
        let call = |request: Value| {
            native_command(&bridge, serde_json::from_value(request).unwrap())
                .unwrap_or_else(|Failure(status, message)| panic!("{status}: {message}"))
        };
        let created = call(json!({"action":"create","project_id":"bench","name":"Bench"}));
        let schematic = include_str!("../../../e2e/lab/fixtures/native-and/schematic.cirsch");
        let library = include_str!("../../../e2e/lab/fixtures/native-and/lab-library.cirlib");
        let original = Digest::of(schematic.as_bytes());
        let assembly = json!({
            "format":"cirnet.document","format_version":"1.0","schema_version":"cirnet-assembly-1.1",
            "kind":"assembly","id":"assembly","extensions":{},"payload":{"assembly":{"name":"Mounted",
            "instances":[{"id":"gate","schematic":{"document":{"resource":"schematic","sha256":original},
            "instance":"G"},"transform":{"translation_mm":[0,0,0],"rotation_xyzw":[0,0,0,1],"scale":[1,1,1]}}]}}
        });
        call(
            json!({"action":"register","manifest_revision":created["manifest_revision"],"documents":[
                {"entry":{"id":"lab-library","kind":"library","path":"lab-library.cirlib",
                  "schema_version":"cirnet-library-1.1","links":[]},"contents":library},
                {"entry":{"id":"schematic","kind":"schematic","path":"schematic.cirsch","schema_version":"cirnet-schematic-1.1",
                  "links":[{"relationship":"library","target":"lab-library"}]},"contents":schematic},
                {"entry":{"id":"assembly","kind":"assembly","path":"assembly.cir3d","schema_version":"cirnet-assembly-1.1",
                  "links":[{"relationship":"reference","target":"schematic"}]},"contents":assembly.to_string()}
            ]}),
        );
        let read = call(json!({"action":"read","id":"schematic"}));
        let updated = call(json!({"action":"edit_design","id":"schematic","basis":{
            "manifest_revision":read["manifest_revision"],"document_revision":read["document_revision"],
            "resource_revisions":read["resource_revisions"]
        },"edit":{"kind":"move_symbol","instance":"G","placement":"placement","delta_nm":[1000,0]}}));
        assert_ne!(
            updated["document"]["document_revision"],
            read["document_revision"]
        );
        let projection = call(
            json!({"action":"project","schematic":"schematic","assembly":"assembly",
            "document_revision":updated["document"]["document_revision"]}),
        );
        let graph: Value = serde_json::from_str(projection["graph"].as_str().unwrap()).unwrap();
        assert_eq!(graph["physical"]["instances"][0]["schematic_instance"], "G");
        let reopened = call(json!({"action":"read","id":"assembly"}));
        let bytes: Value = serde_json::from_str(reopened["contents"].as_str().unwrap()).unwrap();
        assert_eq!(
            bytes["payload"]["assembly"]["instances"][0]["schematic"]["document"]["sha256"],
            updated["document"]["document_revision"]
        );
        assert_ne!(
            reopened["resource_revisions"]["assembly"],
            read["resource_revisions"]["assembly"]
        );
        let stale = json!({"action":"edit_design","id":"schematic","basis":{
            "manifest_revision":read["manifest_revision"],"document_revision":read["document_revision"],
            "resource_revisions":read["resource_revisions"]
        },"edit":{"kind":"move_symbol","instance":"G","placement":"placement","delta_nm":[1000,0]}});
        assert!(matches!(
            native_command(&bridge, serde_json::from_value(stale).unwrap()),
            Err(Failure(StatusCode::CONFLICT, _))
        ));
        assert_eq!(call(json!({"action":"read","id":"assembly"})), reopened);
        let instrument = call(json!({"action":"edit_design","id":"assembly","basis":{
            "manifest_revision":reopened["manifest_revision"],
            "document_revision":reopened["document_revision"],
            "resource_revisions":reopened["resource_revisions"]
        },"edit":{"kind":"place_bench_instrument","instance":"scope","instrument":"OSCILLOSCOPE","translation_mm":[15.5,0,-2.25]}}));
        assert_eq!(
            instrument["document"]["design"]["placements"][1]["instrument"],
            "OSCILLOSCOPE"
        );
        let projection =
            call(json!({"action":"project","schematic":"schematic","assembly":"assembly"}));
        let graph: Value = serde_json::from_str(projection["graph"].as_str().unwrap()).unwrap();
        assert!(
            graph["instances"]
                .as_array()
                .unwrap()
                .iter()
                .all(|instance| instance["id"] != "scope")
        );
        let visual = graph["physical"]["instances"]
            .as_array()
            .unwrap()
            .iter()
            .find(|instance| instance["id"] == "scope")
            .unwrap();
        assert_eq!(visual["translation_mm"], json!([15.5, 0., -2.25]));
        assert!(visual.get("schematic_instance").is_none());
        assert!(visual.get("component").is_none());
    }
}

fn origin_allowed(bridge: &Bridge, headers: &HeaderMap) -> bool {
    headers.get(header::HOST).is_some_and(|host| host == HOST)
        && headers.get(header::ORIGIN) == Some(&bridge.origin)
}

fn cors(bridge: &Bridge, response: impl IntoResponse) -> Response {
    let mut response = response.into_response();
    let headers = response.headers_mut();
    headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, bridge.origin.clone());
    headers.insert(header::VARY, HeaderValue::from_static("Origin"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn error_response(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({"message": message}))).into_response()
}

async fn preflight(State(bridge): State<Arc<Bridge>>, headers: HeaderMap) -> Response {
    if !origin_allowed(&bridge, &headers)
        || headers
            .get(header::ACCESS_CONTROL_REQUEST_METHOD)
            .is_none_or(|method| method != Method::POST.as_str())
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut response = cors(&bridge, StatusCode::NO_CONTENT);
    let headers = response.headers_mut();
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("POST"),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("Authorization, Content-Type"),
    );
    headers.insert(
        "access-control-allow-private-network",
        HeaderValue::from_static("true"),
    );
    response
}

async fn dispatch(State(bridge): State<Arc<Bridge>>, http: HttpRequest) -> Response {
    let headers = http.headers();
    if !origin_allowed(&bridge, headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if headers
        .get(header::AUTHORIZATION)
        .is_none_or(|token| token.as_bytes() != bridge.token.as_bytes())
    {
        return cors(
            &bridge,
            error_response(
                StatusCode::UNAUTHORIZED,
                "The native project token was rejected.",
            ),
        );
    }
    let Ok(permit) = bridge.transactions.clone().try_acquire_owned() else {
        return cors(
            &bridge,
            error_response(
                StatusCode::SERVICE_UNAVAILABLE,
                "The native project is busy.",
            ),
        );
    };
    let request = match timeout(
        Duration::from_secs(10),
        Json::<Request>::from_request(http, &()),
    )
    .await
    {
        Ok(Ok(Json(request))) => request,
        Err(_) => {
            return cors(
                &bridge,
                error_response(
                    StatusCode::REQUEST_TIMEOUT,
                    "The native project request timed out.",
                ),
            );
        }
        Ok(Err(error)) => {
            return cors(
                &bridge,
                error_response(error.status(), "Invalid native project request."),
            );
        }
    };
    let project = bridge.clone();
    let response = match tokio::task::spawn_blocking(move || {
        let _permit = permit;
        native_command(&project, request)
    })
    .await
    {
        Ok(Ok(value)) => Json(value).into_response(),
        Ok(Err(Failure(status, error))) => error_response(status, &error),
        Err(_) => error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "The native project operation failed.",
        ),
    };
    cors(&bridge, response)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error>> {
    let mut args = std::env::args_os().skip(1);
    let manifest = PathBuf::from(args.next().ok_or("Expected an absolute .cirproj path.")?);
    if manifest.as_os_str() == "--version" && args.len() == 0 {
        println!("cirnet-native-project {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    let origin = args.next().ok_or("Expected the exact workbench origin.")?;
    let origin = origin.to_str().ok_or("Invalid workbench origin.")?;
    let standard_library = match (args.next(), args.next()) {
        (None, None) => None,
        (Some(path), Some(expected)) => {
            let path = PathBuf::from(path);
            if !path.is_absolute()
                || !path.is_file()
                || path.metadata()?.len() > PROJECT_BYTES as u64
            {
                return Err("Expected an absolute, bounded native catalog file.".into());
            }
            let library = std::fs::read_to_string(path)?;
            if expected.to_str() != Some(Digest::of(library.as_bytes()).as_str()) {
                return Err("Native catalog digest did not match.".into());
            }
            Some(library)
        }
        _ => return Err("Supply both the catalog file and its expected SHA-256.".into()),
    };
    let uri: Uri = origin.parse()?;
    let secure = uri.scheme_str() == Some("https")
        || uri.scheme_str() == Some("http")
            && matches!(uri.host(), Some("127.0.0.1" | "localhost"));
    if args.next().is_some()
        || !secure
        || uri
            .authority()
            .is_none_or(|authority| authority.as_str().contains('@'))
        || uri.path() != "/"
        || uri.query().is_some()
        || origin.ends_with('/')
        || !manifest.is_absolute()
        || manifest
            .extension()
            .is_none_or(|extension| extension != "cirproj")
    {
        return Err(
            "Usage: cirnet-native-project ABSOLUTE_PROJECT.cirproj WORKBENCH_ORIGIN [ABSOLUTE_CATALOG SHA256]".into(),
        );
    }
    let parent = manifest
        .parent()
        .ok_or("Expected a project parent folder.")?
        .canonicalize()?;
    let manifest = parent.join(manifest.file_name().ok_or("Expected a project filename.")?);
    let mut secret = [0; 32];
    rand::rngs::OsRng.try_fill_bytes(&mut secret)?;
    let secret: String = secret.iter().map(|byte| format!("{byte:02x}")).collect();
    let listener = TcpListener::bind(HOST).await?;
    let app = Router::new()
        .route("/project", post(dispatch).options(preflight))
        .layer(DefaultBodyLimit::max(PROJECT_BYTES))
        .with_state(Arc::new(Bridge {
            manifest,
            origin: HeaderValue::from_str(origin)?,
            token: format!("Bearer {secret}"),
            transactions: Arc::new(Semaphore::new(1)),
            standard_library,
        }));
    println!("CIRNET_NATIVE_PROJECT_TOKEN={secret}");
    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = tokio::io::copy(&mut tokio::io::stdin(), &mut tokio::io::sink()).await;
        })
        .await?;
    Ok(())
}
