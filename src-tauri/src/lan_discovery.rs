//! Zero-dependency LAN discovery for Amalgative Server (`_amalgative._tcp.local`).
//!
//! Combines a single multicast DNS PTR query (`224.0.0.251:5353`) with direct
//! loopback/local-host probes on port `8788`, verifying each candidate with
//! `GET /info` (800 ms timeout) so only real Amalgative servers are returned.
//! Uses only `std::net` + existing `reqwest`/`futures_util`/`serde` crates.

use std::collections::{HashMap, HashSet};
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, UdpSocket};
use std::time::{Duration, Instant};

use futures_util::future::join_all;
use serde::Serialize;

const MDNS_ADDR: Ipv4Addr = Ipv4Addr::new(224, 0, 0, 251);
const MDNS_PORT: u16 = 5353;
const DEFAULT_SERVER_PORT: u16 = 8788;
const MDNS_SERVICE: &str = "_amalgative._tcp.local";
const MDNS_LISTEN_WINDOW: Duration = Duration::from_millis(450);
const HTTP_PROBE_TIMEOUT: Duration = Duration::from_millis(800);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredServer {
    pub url: String,
    pub name: String,
    pub source: String,
    pub sign_requests: bool,
    pub resumable_uploads: bool,
    pub cloud_client_api: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MdnsCandidate {
    pub host: String,
    pub port: u16,
}

/// Build a DNS PTR query packet for a dot-separated service name (e.g. `_amalgative._tcp.local`).
pub fn build_mdns_ptr_query(service: &str) -> Vec<u8> {
    let mut pkt = Vec::with_capacity(64);
    // Transaction ID (0 for mDNS), flags (0), QDCOUNT=1, AN/NS/AR=0.
    pkt.extend_from_slice(&[0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    for label in service.trim_end_matches('.').split('.') {
        if label.is_empty() || label.len() > 63 {
            continue;
        }
        pkt.push(label.len() as u8);
        pkt.extend_from_slice(label.as_bytes());
    }
    pkt.push(0x00);
    // QTYPE = PTR (12), QCLASS = IN (1) with unicast-response bit cleared.
    pkt.extend_from_slice(&12u16.to_be_bytes());
    pkt.extend_from_slice(&1u16.to_be_bytes());
    pkt
}

/// Read a DNS domain name starting at `offset`, handling compression pointers safely.
fn read_dns_name(pkt: &[u8], start: usize) -> Option<(String, usize)> {
    let mut labels = Vec::new();
    let mut pos = start;
    let mut end_pos = None;
    let mut jumps = 0;

    loop {
        if pos >= pkt.len() {
            return None;
        }
        let len = pkt[pos] as usize;
        if len == 0 {
            if end_pos.is_none() {
                end_pos = Some(pos + 1);
            }
            break;
        }
        if len & 0xC0 == 0xC0 {
            if pos + 1 >= pkt.len() {
                return None;
            }
            jumps += 1;
            if jumps > 32 {
                return None;
            }
            let ptr = ((len & 0x3F) << 8) | (pkt[pos + 1] as usize);
            if end_pos.is_none() {
                end_pos = Some(pos + 2);
            }
            pos = ptr;
            continue;
        }
        if len > 63 || pos + 1 + len > pkt.len() {
            return None;
        }
        let seg = std::str::from_utf8(&pkt[pos + 1..pos + 1 + len]).ok()?;
        labels.push(seg.to_ascii_lowercase());
        pos += 1 + len;
    }

    Some((labels.join("."), end_pos.unwrap_or(pos)))
}

/// Parse SRV and A records out of a raw mDNS response packet and resolve host/port pairs.
pub fn parse_mdns_response(pkt: &[u8]) -> Vec<MdnsCandidate> {
    if pkt.len() < 12 {
        return Vec::new();
    }
    let qdcount = u16::from_be_bytes([pkt[4], pkt[5]]) as usize;
    let ancount = u16::from_be_bytes([pkt[6], pkt[7]]) as usize;
    let nscount = u16::from_be_bytes([pkt[8], pkt[9]]) as usize;
    let arcount = u16::from_be_bytes([pkt[10], pkt[11]]) as usize;
    let total_rr = ancount.saturating_add(nscount).saturating_add(arcount);

    let mut pos = 12;
    for _ in 0..qdcount {
        let Some((_, next)) = read_dns_name(pkt, pos) else {
            return Vec::new();
        };
        if next + 4 > pkt.len() {
            return Vec::new();
        }
        pos = next + 4;
    }

    let mut srv_records: Vec<(String, u16)> = Vec::new();
    let mut a_records: HashMap<String, Ipv4Addr> = HashMap::new();

    for _ in 0..total_rr {
        let Some((name, next)) = read_dns_name(pkt, pos) else {
            break;
        };
        if next + 10 > pkt.len() {
            break;
        }
        let rtype = u16::from_be_bytes([pkt[next], pkt[next + 1]]);
        let rdlength = u16::from_be_bytes([pkt[next + 8], pkt[next + 9]]) as usize;
        let rdata_start = next + 10;
        let Some(rdata_end) = rdata_start.checked_add(rdlength) else {
            break;
        };
        if rdata_end > pkt.len() {
            break;
        }

        if rtype == 33 && rdlength >= 7 {
            // SRV: priority(2), weight(2), port(2), target(name)
            let port = u16::from_be_bytes([pkt[rdata_start + 4], pkt[rdata_start + 5]]);
            if let Some((target, _)) = read_dns_name(pkt, rdata_start + 6) {
                if !target.is_empty() && port > 0 {
                    srv_records.push((target, port));
                }
            }
        } else if rtype == 1 && rdlength == 4 {
            // A record: IPv4 address
            let ip = Ipv4Addr::new(
                pkt[rdata_start],
                pkt[rdata_start + 1],
                pkt[rdata_start + 2],
                pkt[rdata_start + 3],
            );
            a_records.insert(name, ip);
        }

        pos = rdata_end;
    }

    let mut out = Vec::new();
    for (target, port) in srv_records {
        let host = if let Some(ip) = a_records.get(&target) {
            ip.to_string()
        } else {
            target
        };
        out.push(MdnsCandidate { host, port });
    }
    out
}

/// Detect the machine's primary outbound IPv4 address without sending network traffic.
fn detect_local_ipv4() -> Option<Ipv4Addr> {
    let sock = UdpSocket::bind(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    sock.connect(SocketAddrV4::new(Ipv4Addr::new(8, 8, 8, 8), 80)).ok()?;
    match sock.local_addr().ok()? {
        SocketAddr::V4(v4) if !v4.ip().is_loopback() && !v4.ip().is_unspecified() => Some(*v4.ip()),
        _ => None,
    }
}

/// Send one mDNS PTR query on `224.0.0.251:5353` and collect responses briefly.
fn query_mdns_candidates() -> Vec<String> {
    let Ok(sock) = UdpSocket::bind(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 0)) else {
        return Vec::new();
    };
    let _ = sock.set_read_timeout(Some(Duration::from_millis(120)));
    let _ = sock.set_multicast_loop_v4(true);

    let query = build_mdns_ptr_query(MDNS_SERVICE);
    let _ = sock.send_to(&query, SocketAddrV4::new(MDNS_ADDR, MDNS_PORT));

    let mut urls = Vec::new();
    let mut buf = [0u8; 4096];
    let deadline = Instant::now() + MDNS_LISTEN_WINDOW;

    while Instant::now() < deadline {
        match sock.recv_from(&mut buf) {
            Ok((n, _)) => {
                for cand in parse_mdns_response(&buf[..n]) {
                    urls.push(format!("http://{}:{}", cand.host, cand.port));
                }
            }
            Err(e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                continue;
            }
            Err(_) => break,
        }
    }
    urls
}

/// Validate a `/info` JSON payload from a candidate URL and extract summary metadata.
pub fn parse_server_info(url: &str, source: &str, body: &serde_json::Value) -> Option<DiscoveredServer> {
    let obj = body.as_object()?;
    let looks_like_amalgative = obj
        .get("service")
        .and_then(|v| v.as_str())
        .map(|s| s.to_ascii_lowercase().contains("amalgative"))
        .unwrap_or(false)
        || obj.contains_key("huddles")
        || obj.contains_key("planrooms")
        || obj.contains_key("signRequests")
        || obj.contains_key("resumableUploads")
        || obj.contains_key("connectUri")
        || obj.contains_key("mdns")
        || obj
            .get("name")
            .and_then(|v| v.as_str())
            .map(|s| s.to_ascii_lowercase().contains("amalgative"))
            .unwrap_or(false);

    if !looks_like_amalgative {
        return None;
    }

    let name = obj
        .get("name")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("Amalgative Server")
        .to_string();

    let sign_requests = obj
        .get("signRequests")
        .and_then(|v| v.get("enabled"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let resumable_uploads = obj
        .get("resumableUploads")
        .and_then(|v| v.get("enabled"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let cloud_client_api = obj
        .get("capabilities")
        .and_then(|v| v.get("cloud"))
        .and_then(|v| v.get("clientApi"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    Some(DiscoveredServer {
        url: url.trim_end_matches('/').to_string(),
        name,
        source: source.to_string(),
        sign_requests,
        resumable_uploads,
        cloud_client_api,
    })
}

async fn probe_candidate(client: &reqwest::Client, url: String, source: &'static str) -> Option<DiscoveredServer> {
    let info_url = format!("{}/info", url.trim_end_matches('/'));
    let resp = client.get(&info_url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body = resp.json::<serde_json::Value>().await.ok()?;
    parse_server_info(&url, source, &body)
}

#[tauri::command]
pub async fn discover_lan_servers() -> Vec<DiscoveredServer> {
    let mdns_urls = tokio::task::spawn_blocking(query_mdns_candidates)
        .await
        .unwrap_or_default();

    let mut seen = HashSet::new();
    let mut targets: Vec<(String, &'static str)> = Vec::new();

    for url in mdns_urls {
        let norm = url.trim_end_matches('/').to_string();
        if seen.insert(norm.clone()) {
            targets.push((norm, "mdns"));
        }
    }

    let mut probes = vec![
        format!("http://127.0.0.1:{DEFAULT_SERVER_PORT}"),
        format!("http://localhost:{DEFAULT_SERVER_PORT}"),
    ];
    if let Some(local_ip) = detect_local_ipv4() {
        probes.push(format!("http://{local_ip}:{DEFAULT_SERVER_PORT}"));
    }
    for url in probes {
        let norm = url.trim_end_matches('/').to_string();
        if seen.insert(norm.clone()) {
            targets.push((norm, "probe"));
        }
    }

    let Ok(client) = reqwest::Client::builder().timeout(HTTP_PROBE_TIMEOUT).build() else {
        return Vec::new();
    };

    let futs = targets
        .into_iter()
        .map(|(url, src)| probe_candidate(&client, url, src));

    let results = join_all(futs).await;
    results.into_iter().flatten().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_valid_mdns_ptr_query() {
        let pkt = build_mdns_ptr_query("_amalgative._tcp.local");
        assert_eq!(&pkt[4..6], &[0x00, 0x01]); // QDCOUNT = 1
        assert_eq!(pkt[12], 11);
        assert_eq!(&pkt[13..24], b"_amalgative");
        let tail = &pkt[pkt.len() - 4..];
        assert_eq!(&tail[0..2], &12u16.to_be_bytes()); // PTR
        assert_eq!(&tail[2..4], &1u16.to_be_bytes()); // IN
    }

    #[test]
    fn parses_compressed_srv_and_a_records() {
        // Header: 0 questions, 2 answers (SRV + A)
        let mut pkt = vec![0x00, 0x00, 0x84, 0x00, 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00];
        // Answer 1 name at offset 12: "svc._amalgative._tcp.local."
        let svc_offset = pkt.len();
        for lbl in ["svc", "_amalgative", "_tcp", "local"] {
            pkt.push(lbl.len() as u8);
            pkt.extend_from_slice(lbl.as_bytes());
        }
        pkt.push(0);
        // Type SRV (33), class IN (1), TTL 120
        pkt.extend_from_slice(&33u16.to_be_bytes());
        pkt.extend_from_slice(&1u16.to_be_bytes());
        pkt.extend_from_slice(&120u32.to_be_bytes());
        // Target name: "studio.local." (len 6 + "studio" + 5 + "local" + 0 = 14 bytes)
        let target_bytes = b"\x06studio\x05local\x00";
        let rdlen = 6 + target_bytes.len();
        pkt.extend_from_slice(&(rdlen as u16).to_be_bytes());
        pkt.extend_from_slice(&0u16.to_be_bytes()); // priority
        pkt.extend_from_slice(&0u16.to_be_bytes()); // weight
        pkt.extend_from_slice(&8788u16.to_be_bytes()); // port
        let target_offset = pkt.len();
        pkt.extend_from_slice(target_bytes);

        // Answer 2 name: compression pointer to "studio.local."
        pkt.push(0xC0 | ((target_offset >> 8) as u8));
        pkt.push((target_offset & 0xFF) as u8);
        let _ = svc_offset;
        // Type A (1), class IN (1), TTL 120, rdlen 4, IP 192.168.1.50
        pkt.extend_from_slice(&1u16.to_be_bytes());
        pkt.extend_from_slice(&1u16.to_be_bytes());
        pkt.extend_from_slice(&120u32.to_be_bytes());
        pkt.extend_from_slice(&4u16.to_be_bytes());
        pkt.extend_from_slice(&[192, 168, 1, 50]);

        let cands = parse_mdns_response(&pkt);
        assert_eq!(
            cands,
            vec![MdnsCandidate {
                host: "192.168.1.50".to_string(),
                port: 8788,
            }]
        );
    }

    #[test]
    fn rejects_truncated_and_looping_dns_pointers() {
        assert!(parse_mdns_response(&[0, 1, 2]).is_empty());
        // Self-referencing pointer at offset 12.
        let pkt = vec![
            0x00, 0x00, 0x84, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00,
            0xC0, 0x0C,
        ];
        assert!(parse_mdns_response(&pkt).is_empty());
    }

    #[test]
    fn extracts_discovered_server_from_info_json() {
        let ok_json = serde_json::json!({
            "name": "Studio Server",
            "version": "0.2.13",
            "signRequests": { "enabled": true },
            "resumableUploads": { "enabled": true },
            "capabilities": { "cloud": { "clientApi": true } }
        });
        let s = parse_server_info("http://192.168.1.50:8788/", "mdns", &ok_json).unwrap();
        assert_eq!(s.url, "http://192.168.1.50:8788");
        assert_eq!(s.name, "Studio Server");
        assert_eq!(s.source, "mdns");
        assert!(s.sign_requests);
        assert!(s.resumable_uploads);
        assert!(s.cloud_client_api);

        let unrelated = serde_json::json!({ "status": "ok" });
        assert!(parse_server_info("http://127.0.0.1:8788", "probe", &unrelated).is_none());
    }
}
