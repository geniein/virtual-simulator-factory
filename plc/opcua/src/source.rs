// The SDK owns OPC UA sessions. This boundary only exchanges process images and writes.
use serde::Deserialize;
use serde_json::json;
use std::io::{self, Write};
use std::sync::Mutex;
use vsf_plc::industrial::Shared;

#[derive(Deserialize)]
pub struct Snapshot {
    pub running: bool,
    pub emergency: bool,
    pub stations: Vec<Station>,
}
#[derive(Deserialize)]
pub struct Station {
    pub id: String,
    pub name: String,
    pub online: bool,
    pub enabled: bool,
    pub vin: String,
    pub interlock: String,
    pub fault: String,
    pub ready: bool,
    pub transfer: bool,
    pub address: String,
    #[serde(deserialize_with = "mask")]
    pub inputs: u64,
    #[serde(deserialize_with = "mask")]
    pub i: u64,
    #[serde(deserialize_with = "mask")]
    pub q: u64,
    pub data: Vec<u8>,
}
pub enum Source {
    Plc(Shared),
    Line(Mutex<()>),
}
#[derive(Clone, Copy)]
pub enum Target {
    Input(usize, usize),
    Data(usize, usize),
}

fn request<T: serde::de::DeserializeOwned>(
    lock: &Mutex<()>,
    msg: serde_json::Value,
) -> io::Result<T> {
    let _guard = lock.lock().unwrap();
    writeln!(io::stdout(), "VSF {msg}")?;
    io::stdout().flush()?;
    let mut line = String::new();
    if io::stdin().read_line(&mut line)? == 0 {
        return Err(io::Error::other("backend disconnected"));
    }
    Ok(serde_json::from_str(&line)?)
}
impl Source {
    pub fn snapshot(&self) -> io::Result<Snapshot> {
        match self {
            Self::Line(lock) => request(lock, json!({"op":"snapshot"})),
            Self::Plc(image) => {
                let m = image.lock().unwrap();
                Ok(Snapshot {
                    running: !m.fault,
                    emergency: false,
                    stations: vec![Station {
                        id: "PLC1".into(),
                        name: "PLC1".into(),
                        online: true,
                        enabled: !m.locked,
                        vin: String::new(),
                        interlock: if m.locked { "LOCKED" } else { "" }.into(),
                        fault: if m.fault { "FAULT" } else { "" }.into(),
                        ready: false,
                        transfer: m.outputs & 16 != 0,
                        address: json!({"base":10000}).to_string(),
                        inputs: m.inputs,
                        i: m.sensed,
                        q: m.outputs,
                        data: m.data.to_vec(),
                    }],
                })
            }
        }
    }
    pub fn set(&self, id: &str, target: Target, data: Vec<u8>) -> u8 {
        let (op, pos, width) = match target {
            Target::Input(pos, width) => ("input", pos, width),
            Target::Data(pos, width) => ("data", pos, width),
        };
        match self {
            Self::Line(lock) => request(
                lock,
                json!({"op":op,"id":id,"pos":pos,"width":width,"data":data}),
            )
            .unwrap_or(6),
            Self::Plc(image) => {
                let mut m = image.lock().unwrap();
                let result = match target {
                    Target::Input(_, _) => m.set(
                        pos - 16,
                        width,
                        data.iter().fold(0u64, |n, b| n * 256 + u64::from(*b)),
                    ),
                    Target::Data(_, _) => m.write(pos, &data),
                };
                result.err().unwrap_or(0)
            }
        }
    }
}

fn mask<'de, D: serde::Deserializer<'de>>(d: D) -> Result<u64, D::Error> {
    String::deserialize(d)?
        .parse()
        .map_err(serde::de::Error::custom)
}
