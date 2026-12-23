mod source;
use opcua::server::address_space::VariableBuilder;
use opcua::server::diagnostics::NamespaceMetadata;
use opcua::server::node_manager::memory::{
    simple_node_manager, InMemoryNodeManager, SimpleNodeManager,
};
use opcua::server::{ServerBuilder, ServerEndpoint, ANONYMOUS_USER_TOKEN_ID};
use opcua::types::{DataValue, NodeId, StatusCode, UAString, Variant};
use source::{Snapshot, Source, Target};
use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex, RwLock},
    time::Duration,
};
use vsf_plc::{
    industrial::{self, Protocol},
    network::Runtime,
    Cpu,
};

const NS: &str = "urn:vsf:assembly";
struct Point {
    value: Variant,
    ty: u32,
    target: Option<Target>,
}
fn text(s: String) -> Variant {
    Variant::String(UAString::from(s))
}
fn points(snapshot: Snapshot) -> HashMap<String, Point> {
    let mut map = HashMap::new();
    let mut put = |key: String, value: Variant, ty, target| {
        map.insert(key, Point { value, ty, target });
    };
    let ids: Vec<_> = snapshot.stations.iter().map(|s| &s.id).collect();
    put(
        "VSF.StationIds".into(),
        text(serde_json::to_string(&ids).unwrap()),
        12,
        None,
    );
    put("VSF.Running".into(), snapshot.running.into(), 1, None);
    put("VSF.Emergency".into(), snapshot.emergency.into(), 1, None);
    for s in snapshot.stations {
        let root = format!("VSF.PLC.{}.", s.id);
        let mut add =
            |name: &str, value, ty, target| put(format!("{root}{name}"), value, ty, target);
        for (key, v) in [
            ("Online", s.online),
            ("Enabled", s.enabled),
            ("Transfer", s.transfer),
            ("SignOffReady", s.ready),
        ] {
            add(key, Variant::Boolean(v), 1, None);
        }
        for (key, v) in [
            ("Name", s.name),
            ("VIN", s.vin),
            ("Fault", s.fault),
            ("Interlock", s.interlock),
            ("AddressMap", s.address),
        ] {
            add(key, text(v), 12, None);
        }
        for (key, v) in [("I", s.i), ("Q", s.q)] {
            add(
                key,
                Variant::from((0..64).map(|i| v & (1u64 << i) != 0).collect::<Vec<bool>>()),
                1,
                None,
            );
        }
        for i in 16..64 {
            add(
                &format!("Input{i}"),
                Variant::Boolean(s.inputs & (1 << i) != 0),
                1,
                Some(Target::Input(i, 1)),
            );
        }
        for i in 0..3 {
            let pos = 16 + i * 16;
            add(
                &format!("Word{i}"),
                Variant::UInt16((s.inputs >> pos) as u16),
                5,
                Some(Target::Input(pos, 16)),
            );
        }
        for (name, ty, start, count, base, width) in [
            ("Word", 5, 3, 8, 0, 2),
            ("DWord", 7, 0, 4, 16, 4),
            ("Float", 10, 0, 4, 32, 4),
            ("String", 12, 0, 2, 48, 24),
        ] {
            for i in 0..count {
                let pos = base + i * width;
                let raw = &s.data[pos..pos + width];
                let v = match ty {
                    5 => Variant::UInt16(u16::from_be_bytes(raw.try_into().unwrap())),
                    7 => Variant::UInt32(u32::from_be_bytes(raw.try_into().unwrap())),
                    10 => Variant::Float(f32::from_be_bytes(raw.try_into().unwrap())),
                    _ => text(String::from_utf8_lossy(raw).trim_end_matches('\0').into()),
                };
                add(
                    &format!("{name}{}", start + i),
                    v,
                    ty,
                    Some(Target::Data(pos, width)),
                );
            }
        }
    }
    map
}
fn write(source: &Source, id: &str, target: Target, ty: u32, value: DataValue) -> StatusCode {
    let data = match (ty, value.value) {
        (1, Some(Variant::Boolean(b))) => vec![u8::from(b)],
        (5, Some(Variant::UInt16(n))) => n.to_be_bytes().to_vec(),
        (7, Some(Variant::UInt32(n))) => n.to_be_bytes().to_vec(),
        (10, Some(Variant::Float(n))) if n.is_finite() => n.to_be_bytes().to_vec(),
        (10, Some(Variant::Float(_))) => return StatusCode::BadOutOfRange,
        (12, Some(Variant::String(s))) => {
            let mut b = s.to_string().into_bytes();
            if b.len() > 24 || b.contains(&0) {
                return StatusCode::BadOutOfRange;
            }
            b.resize(24, 0);
            b
        }
        _ => return StatusCode::BadTypeMismatch,
    };
    match source.set(id, target, data) {
        0 => StatusCode::Good,
        3 => StatusCode::BadOutOfRange,
        2 => StatusCode::BadNodeIdUnknown,
        _ => StatusCode::BadInvalidState,
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let mode = args
        .first()
        .ok_or("expected --line or compiled program.ir")?;
    let port = args
        .get(1)
        .map(String::as_str)
        .unwrap_or("4840")
        .parse::<u16>()?;
    let public = args
        .get(2)
        .map(|s| s.parse::<u16>())
        .transpose()?
        .unwrap_or(port);
    let runtime;
    let mut listeners = vec![];
    let source = Arc::new(if mode == "--line" {
        Source::Line(Mutex::new(()))
    } else {
        runtime = Runtime::new(Cpu::load(&std::fs::read_to_string(mode)?)?);
        for (kind, port, base) in [
            ("mc", 5000, "100"),
            ("s7", 1102, "1"),
            ("cip", 44818, "-"),
            ("modbus", 1502, "10000"),
        ] {
            listeners.push(industrial::listen(
                Protocol::parse(kind, base).unwrap(),
                "127.0.0.1",
                port,
                runtime.image(),
            )?);
        }
        Source::Plc(runtime.image())
    });
    let (server, handle) = ServerBuilder::new()
        .application_name("VSF")
        .application_uri("urn:vsf:server")
        .host("127.0.0.1")
        .port(port)
        .discovery_urls(vec![format!("opc.tcp://127.0.0.1:{public}/vsf")])
        .add_endpoint(
            "vsf",
            ServerEndpoint::new_none("/vsf", &[ANONYMOUS_USER_TOKEN_ID.to_string()]),
        )
        .default_endpoint("vsf")
        .with_node_manager(simple_node_manager(
            NamespaceMetadata {
                namespace_uri: NS.into(),
                ..Default::default()
            },
            "vsf",
        ))
        .build()
        .map_err(|_| "OPC UA configuration")?;
    let ns = handle.get_namespace_index(NS).ok_or("namespace")?;
    let manager = handle
        .node_managers()
        .get_of_type::<SimpleNodeManager>()
        .ok_or("node manager")?;
    let cache = Arc::new(RwLock::new(HashMap::<String, Point>::new()));
    let root = NodeId::new(ns, "VSF");
    manager
        .address_space()
        .write()
        .add_folder(&root, "VSF", "VSF", &NodeId::objects_folder_id());
    let mut folders = HashSet::new();
    let mut keys = HashSet::new();
    let refresh = move |folders: &mut HashSet<String>,
                        keys: &mut HashSet<String>|
          -> std::io::Result<()> {
        let snapshot = source.snapshot()?;
        let new_folders: HashSet<_> = snapshot
            .stations
            .iter()
            .map(|s| format!("VSF.PLC.{}", s.id))
            .collect();
        let next = points(snapshot);
        let current: HashSet<_> = next.keys().cloned().collect();
        let addr = manager.address_space();
        let mut space = addr.write();
        for key in keys
            .difference(&current)
            .chain(folders.difference(&new_folders))
        {
            space.delete(&NodeId::new(ns, key.as_str()), true);
        }
        for key in new_folders.difference(folders) {
            let name = &key[8..];
            space.add_folder(&NodeId::new(ns, key.as_str()), name, name, &root);
        }
        for key in current.difference(keys) {
            let point = &next[key];
            let node = NodeId::new(ns, key.as_str());
            let (parent, name) = key.rsplit_once('.').unwrap();
            let mut builder = VariableBuilder::new(&node, name, name)
                .organized_by(&NodeId::new(ns, parent))
                .data_type(NodeId::new(0, point.ty))
                .value(point.value.clone());
            if matches!(name, "I" | "Q") {
                builder = builder.value_rank(1).array_dimensions(&[64]);
            }
            if let Some(target) = point.target {
                builder = builder.writable();
                let src = source.clone();
                let id = parent[8..].to_string();
                let ty = point.ty;
                manager
                    .inner()
                    .add_write_callback(node.clone(), move |v, _| write(&src, &id, target, ty, v));
            }
            if !builder.insert(&mut *space) {
                return Err(std::io::Error::other(format!("invalid variable {key}")));
            }
            let data = cache.clone();
            let path = key.clone();
            manager.inner().add_read_callback(node, move |_, _, _| {
                data.read()
                    .unwrap()
                    .get(&path)
                    .map(|p| DataValue::new_now(p.value.clone()))
                    .ok_or(StatusCode::BadNodeIdUnknown)
            });
        }
        *cache.write().unwrap() = next;
        *keys = current;
        *folders = new_folders;
        Ok(())
    };
    refresh(&mut folders, &mut keys)?;
    let cancel = handle.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(100));
        if let Err(e) = refresh(&mut folders, &mut keys) {
            eprintln!("{e}");
            cancel.cancel();
            break;
        }
    });
    tokio::select! {
    result=server.run()=>result.map_err(|_|"OPC UA run failed")?,
    _=tokio::signal::ctrl_c()=>handle.cancel()
    }
    Ok(())
}
