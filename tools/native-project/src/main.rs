//! The local workbench grants access to one operator-selected native project.
#![forbid(unsafe_code)]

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
    Command, ProjectSession, ProjectionContext, ReadContext, Registration,
    format::{
        CodecRegistry, Digest, DocumentEntry, Limits, Manifest, engineering::EngineeringDocument,
        package::Compression,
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
    Register {
        manifest_revision: Digest,
        documents: Vec<NativeDocument>,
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
            "id": entry.id, "kind": entry.kind, "title": entry.title,
        })).collect::<Vec<_>>(),
    })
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

fn save_document(
    session: &mut ProjectSession,
    id: String,
    bytes: Vec<u8>,
    basis: &ReadContext,
    codecs: &CodecRegistry,
) -> Result<(), Failure> {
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

fn project_snapshot(
    context: &ProjectionContext<'_>,
    schematic: &str,
    assembly: Option<&str>,
    replacement: Option<(&str, &[u8], &Digest)>,
) -> Result<ProjectedGraph, Failure> {
    let resources = context
        .resource_revisions()
        .map(|(id, revision)| {
            if let Some((selected, data, digest)) = replacement
                && id == selected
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

fn native_command(bridge: &Bridge, request: Request) -> Outcome {
    let limits = Limits::default();
    if let Request::Create { project_id, name } = request {
        let manifest = Manifest::new(&project_id, &name, vec!["electronics".into()]);
        let created =
            ProjectSession::create(&bridge.manifest, manifest, limits).map_err(validation)?;
        return Ok(summary(&created));
    }
    let mut session = ProjectSession::open(&bridge.manifest, limits).map_err(validation)?;
    let codecs = CodecRegistry::new();
    match request {
        Request::Create { .. } => unreachable!(),
        Request::Open => Ok(summary(&session)),
        Request::Read { id } => read_document(&session, &id),
        Request::Register {
            manifest_revision,
            documents,
        } => {
            if &manifest_revision != session.content_revision() {
                return Err(outdated());
            }
            let entries = documents
                .into_iter()
                .map(|document| Registration::Document {
                    entry: document.entry,
                    bytes: Box::new(Cursor::new(document.contents.into_bytes())),
                })
                .collect();
            let basis = current_resources(&session).map_err(validation)?;
            let command = session
                .prepare(Command::RegisterBatch { entries }, &basis)
                .map_err(validation)?;
            session.execute(command, &codecs).map_err(validation)?;
            Ok(summary(&session))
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
            edit.apply(&mut design).map_err(validation)?;
            let bytes = design
                .encode(entry, extensions, &limits)
                .map_err(validation)?;
            save_document(&mut session, id.clone(), bytes, &basis, &codecs)?;
            Ok(json!({"project": summary(&session), "document": read_document(&session, &id)?}))
        }
        Request::AddPhysicalLink {
            id,
            schematic,
            basis: expected,
            link,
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
                design::add_physical_link(&mut design, link).map_err(validation)?;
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
                let resources = context
                    .resource_revisions()
                    .map(|(id, _)| id)
                    .collect::<Vec<_>>();
                let basis = session.read_revisions(&resources).map_err(validation)?;
                session
                    .validate_read_set(context.read_context())
                    .map_err(validation)?;
                (imported.bytes, basis)
            };
            let command = session
                .prepare(
                    Command::SaveDocument {
                        id: schematic,
                        bytes: Box::new(Cursor::new(bytes)),
                    },
                    &basis,
                )
                .map_err(validation)?;
            session.execute(command, &codecs).map_err(validation)?;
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
            "Usage: cirnet-native-project ABSOLUTE_PROJECT.cirproj WORKBENCH_ORIGIN".into(),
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
        }));
    println!("CIRNET_NATIVE_PROJECT_TOKEN={secret}");
    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = tokio::io::copy(&mut tokio::io::stdin(), &mut tokio::io::sink()).await;
        })
        .await?;
    Ok(())
}
