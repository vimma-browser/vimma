/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

//! `vimma-ctl mcp` against a fake control server speaking protocol 2 as the agent role
//! (docs/specs/vimma-mcp.md, sub-PR 3's test plan): the binary over real stdio, and the serve
//! loop through the library where a test needs short timers.

use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use vimma_ctl::json::{Value, parse};
use vimma_ctl::mcp_serve::{Settings, serve};

const TOKEN: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
/// A one-time ticket an agent CLI's vimma-ctl gets in its environment (builtin-agent-cli C3).
const TICKET: &str = "a1b2c3d4e5f60718a1b2c3d4e5f60718a1b2c3d4e5f60718a1b2c3d4e5f60718";
// Vimma's version in the welcome is older than this vimma-ctl's, so only the version tests at
// the end see the note for an older client (docs/specs/ship-vimma-ctl.md).
const WELCOME: &str =
    r#"{"type":"welcome","protocol":2,"app":"Vimma","version":"0.1.0","role":"agent"}"#;
/// A Vimma newer than any vimma-ctl.
const NEWER_WELCOME: &str =
    r#"{"type":"welcome","protocol":2,"app":"Vimma","version":"999.0.0","role":"agent"}"#;
const INIT: &str = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"claude-code","version":"2.1.0"}}}"#;

struct TempDir(PathBuf);

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

impl std::ops::Deref for TempDir {
    type Target = Path;
    fn deref(&self) -> &Path {
        &self.0
    }
}

fn temp_profile() -> TempDir {
    static N: AtomicUsize = AtomicUsize::new(0);
    let dir = std::env::temp_dir().join(format!(
        "vimma-ctl-mcp-{}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::SeqCst)
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    TempDir(dir)
}

fn write_discovery(profile: &Path, text: &str) {
    use std::os::unix::fs::PermissionsExt;
    let path = profile.join("vimma-control.json");
    fs::write(&path, text).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
}

fn discovery_v2(port: u16, roles: &str) -> String {
    format!(r#"{{"protocol":2,"port":{port},"token":"{TOKEN}","pid":1,"roles":{roles}}}"#)
}

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    match v.get(key) {
        Some(Value::String(s)) => s,
        other => panic!("{key}: {other:?} in {v}"),
    }
}

fn id_of(v: &Value) -> u64 {
    v.get("id").and_then(Value::as_u64).unwrap()
}

/// What the fake Vimma saw: the hello's role and each request's command and args.
#[derive(Debug, Default, Clone)]
struct Seen {
    hellos: Vec<Value>,
    auths: Vec<Value>,
    requests: Vec<Value>,
    closed: usize,
}

/// A fake Vimma: the real handshake for the agent role, `agent-hello`, then `answer` for each
/// later request (its value, or `None` to send nothing yet). Accepts connection after
/// connection. `push` sends a line on the newest connection.
struct FakeVimma {
    profile: TempDir,
    port: u16,
    seen: Arc<Mutex<Seen>>,
    latest: Arc<Mutex<Option<TcpStream>>>,
}

type Answer = Box<dyn FnMut(&Value) -> Option<String> + Send>;

impl FakeVimma {
    fn start(answer: Answer) -> Self {
        Self::start_as(WELCOME, answer)
    }

    /// [`FakeVimma::start`] with its own `welcome` line, which names Vimma's version.
    fn start_as(welcome: &'static str, answer: Answer) -> Self {
        Self::start_with(welcome, None, answer)
    }

    /// A Vimma that takes only `TICKET` (docs/specs/builtin-agent-cli.md C3): the hello must
    /// name it by its id, the proof is made with it, and the auth must carry it, never a token.
    fn with_ticket(answer: Answer) -> Self {
        Self::start_with(WELCOME, Some(TICKET), answer)
    }

    /// [`FakeVimma::start`], but an `agent-ping` goes to `answer` too, as any request does.
    fn start_answering_pings(answer: Answer) -> Self {
        Self::start_full(WELCOME, None, false, answer)
    }

    fn start_with(welcome: &'static str, ticket: Option<&'static str>, answer: Answer) -> Self {
        Self::start_full(welcome, ticket, true, answer)
    }

    /// `pings`: answer every `agent-ping` at once, as Vimma does.
    fn start_full(
        welcome: &'static str,
        ticket: Option<&'static str>,
        pings: bool,
        answer: Answer,
    ) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let profile = temp_profile();
        write_discovery(&profile, &discovery_v2(port, r#"["agent"]"#));
        let seen = Arc::new(Mutex::new(Seen::default()));
        let latest = Arc::new(Mutex::new(None));
        let answer = Arc::new(Mutex::new(answer));
        let (s, l) = (seen.clone(), latest.clone());
        thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(stream) = stream else { break };
                *l.lock().unwrap() = Some(stream.try_clone().unwrap());
                let (s, answer) = (s.clone(), answer.clone());
                thread::spawn(move || serve_one(stream, welcome, ticket, pings, &s, &answer));
            }
        });
        Self {
            profile,
            port,
            seen,
            latest,
        }
    }

    /// A Vimma that answers every request with `result` (an `ok: true` body).
    fn answering(result: &'static str) -> Self {
        Self::start(Box::new(move |req| {
            Some(format!(
                r#"{{"type":"response","id":{},"ok":true,"result":{result}}}"#,
                id_of(req)
            ))
        }))
    }

    fn seen(&self) -> Seen {
        self.seen.lock().unwrap().clone()
    }

    fn push(&self, line: &str) {
        let mut guard = self.latest.lock().unwrap();
        let stream = guard.as_mut().unwrap();
        stream.write_all(format!("{line}\n").as_bytes()).unwrap();
    }

    fn drop_connection(&self) {
        if let Some(s) = self.latest.lock().unwrap().take() {
            let _ = s.shutdown(std::net::Shutdown::Both);
        }
    }

    /// Wait until `pred` holds for what the fake saw.
    fn wait_for(&self, what: &str, pred: impl Fn(&Seen) -> bool) -> Seen {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let seen = self.seen();
            if pred(&seen) {
                return seen;
            }
            assert!(
                Instant::now() < deadline,
                "timed out waiting for {what}: {seen:?}"
            );
            thread::sleep(Duration::from_millis(10));
        }
    }
}

/// A ticket's id, computed here from the HMAC primitive: `HMAC-SHA256(ticket, "vimma-ticket\0")`.
fn ticket_id(ticket: &str) -> String {
    vimma_ctl::hmac::hex(&vimma_ctl::hmac::hmac_sha256(
        ticket.as_bytes(),
        b"vimma-ticket\0",
    ))
}

fn serve_one(
    stream: TcpStream,
    welcome: &str,
    ticket: Option<&str>,
    pings: bool,
    seen: &Mutex<Seen>,
    answer: &Mutex<Answer>,
) {
    let mut writer = stream.try_clone().unwrap();
    let mut reader = BufReader::new(stream);
    let mut n = 0;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).unwrap_or(0) == 0 {
            break;
        }
        let msg = parse(line.trim_end()).unwrap();
        let out = match n {
            0 => {
                seen.lock().unwrap().hellos.push(msg.clone());
                if let Some(ticket) = ticket {
                    if msg.get("ticket") != Some(&Value::String(ticket_id(ticket))) {
                        let _ = writer.write_all(
                            b"{\"type\":\"response\",\"id\":null,\"ok\":false,\"error\":{\"code\":\"unauthorized\",\"message\":\"no ticket\"}}\n",
                        );
                        break;
                    }
                }
                let key = ticket.unwrap_or(TOKEN);
                let proof = vimma_ctl::protocol::challenge_proof(key, str_of(&msg, "nonce"));
                Some(format!(
                    r#"{{"type":"challenge","protocol":2,"proof":"{proof}"}}"#
                ))
            }
            1 => {
                seen.lock().unwrap().auths.push(msg.clone());
                if let Some(ticket) = ticket {
                    assert_eq!(str_of(&msg, "ticket"), ticket);
                    assert!(msg.get("token").is_none(), "a ticket's auth has no token");
                } else {
                    assert_eq!(str_of(&msg, "token"), TOKEN);
                }
                assert!(
                    msg.get("code").is_none(),
                    "an agent sends no full-control code"
                );
                Some(welcome.to_string())
            }
            _ => {
                seen.lock().unwrap().requests.push(msg.clone());
                if str_of(&msg, "command") == "agent-hello" {
                    Some(format!(
                        r#"{{"type":"response","id":{},"ok":true,"result":{{"workspace":"agent","exists":true}}}}"#,
                        id_of(&msg)
                    ))
                } else if pings && str_of(&msg, "command") == "agent-ping" {
                    Some(format!(
                        r#"{{"type":"response","id":{},"ok":true,"result":{{}}}}"#,
                        id_of(&msg)
                    ))
                } else {
                    (answer.lock().unwrap())(&msg)
                }
            }
        };
        n += 1;
        if let Some(out) = out {
            if writer.write_all(format!("{out}\n").as_bytes()).is_err() {
                break;
            }
        }
    }
    seen.lock().unwrap().closed += 1;
}

/// `vimma-ctl mcp` as an agent tool runs it: stdin and stdout are pipes.
struct Mcp {
    child: Child,
    stdin: Option<ChildStdin>,
    lines: Receiver<String>,
    stderr: Arc<Mutex<String>>,
}

impl Mcp {
    fn start(profile: &Path) -> Self {
        Self::start_env(profile, &[])
    }

    /// [`Mcp::start`] with `env` added to its environment.
    fn start_env(profile: &Path, env: &[(&str, &str)]) -> Self {
        Self::start_with(profile, env, &[])
    }

    /// [`Mcp::start_env`] with `args` after `mcp`.
    fn start_with(profile: &Path, env: &[(&str, &str)], args: &[&str]) -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_vimma-ctl"))
            .arg("--profile")
            .arg(profile)
            .arg("mcp")
            .args(args)
            .env_remove("VIMMA_PROFILE")
            .env_remove("VIMMA_AGENT_TICKET")
            .env_remove("VIMMA_AGENT_PORT")
            .envs(env.iter().copied())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let stdout: ChildStdout = child.stdout.take().unwrap();
        let (tx, lines) = mpsc::channel();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
        let stderr = Arc::new(Mutex::new(String::new()));
        let mut err = child.stderr.take().unwrap();
        let sink = stderr.clone();
        thread::spawn(move || {
            let mut text = String::new();
            let _ = err.read_to_string(&mut text);
            sink.lock().unwrap().push_str(&text);
        });
        Self {
            stdin: child.stdin.take(),
            child,
            lines,
            stderr,
        }
    }

    fn send(&mut self, line: &str) {
        let stdin = self.stdin.as_mut().unwrap();
        stdin.write_all(format!("{line}\n").as_bytes()).unwrap();
        stdin.flush().unwrap();
    }

    /// The next stdout line, which must be one JSON-RPC message.
    fn next(&self) -> Value {
        let line = self
            .lines
            .recv_timeout(Duration::from_secs(10))
            .expect("a line on stdout");
        let v = parse(&line).unwrap_or_else(|e| panic!("stdout is not JSON ({e}): {line}"));
        assert_eq!(
            v.get("jsonrpc"),
            Some(&Value::String("2.0".into())),
            "{line}"
        );
        v
    }

    fn call(&mut self, id: u32, name: &str, arguments: &str) -> Value {
        self.send(&format!(
            r#"{{"jsonrpc":"2.0","id":{id},"method":"tools/call","params":{{"name":"{name}","arguments":{arguments}}}}}"#
        ));
        let r = self.next();
        assert_eq!(id_of(&r), u64::from(id), "{r}");
        r
    }

    /// Close stdin and wait for the exit code.
    fn finish(mut self) -> (Option<i32>, String) {
        drop(self.stdin.take());
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            if let Some(status) = self.child.try_wait().unwrap() {
                thread::sleep(Duration::from_millis(50));
                let err = self.stderr.lock().unwrap().clone();
                return (status.code(), err);
            }
            assert!(
                Instant::now() < deadline,
                "vimma-ctl mcp did not exit on stdin EOF"
            );
            thread::sleep(Duration::from_millis(10));
        }
    }
}

fn content_texts(r: &Value) -> Vec<String> {
    let result = r.get("result").unwrap_or_else(|| panic!("no result: {r}"));
    match result.get("content") {
        Some(Value::Array(items)) => items
            .iter()
            .map(|i| str_of(i, "text").to_string())
            .collect(),
        _ => panic!("no content: {r}"),
    }
}

fn is_error(r: &Value) -> bool {
    r.get("result").and_then(|res| res.get("isError")) == Some(&Value::Bool(true))
}

const READ_RESULT: &str = r#"{"url":"https://docs.rs/serde","title":"serde - Rust","text":"<untrusted-web-content>\nSerde is a framework.\n</untrusted-web-content>","truncated":false,"selection":null,"language":"en","background":true}"#;

#[test]
fn initialize_and_tools_list_need_no_vimma() {
    let profile = temp_profile();
    let mut mcp = Mcp::start(&profile);
    mcp.send(INIT);
    let r = mcp.next();
    assert_eq!(
        r.get("result").unwrap().get("protocolVersion"),
        Some(&Value::String("2025-11-25".into()))
    );
    mcp.send(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#);
    mcp.send(r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#);
    let r = mcp.next();
    assert_eq!(id_of(&r), 2);
    let fixture = parse(include_str!("fixtures/mcp/tools-list.json")).unwrap();
    assert_eq!(r.get("result"), Some(&fixture));
    let (code, _) = mcp.finish();
    assert_eq!(code, Some(0));
}

// agent-tools-core behaviour 8: `--tools core` lists the core fixture and sends the core
// instructions; `--tools full` lists what no option lists.
#[test]
fn mcp_tools_core_lists_the_core_fixture() {
    let profile = temp_profile();
    for (args, fixture, core) in [
        (
            &["--tools", "core"][..],
            include_str!("fixtures/mcp/tools-list-core.json"),
            true,
        ),
        (
            &["--tools=core"][..],
            include_str!("fixtures/mcp/tools-list-core.json"),
            true,
        ),
        (
            &["--tools", "full"][..],
            include_str!("fixtures/mcp/tools-list.json"),
            false,
        ),
    ] {
        let mut mcp = Mcp::start_with(&profile, &[], args);
        mcp.send(INIT);
        let r = mcp.next();
        let Some(Value::String(instructions)) =
            r.get("result").and_then(|res| res.get("instructions"))
        else {
            panic!("{r}")
        };
        assert_eq!(instructions.chars().count() <= 1500, core, "{args:?}");
        mcp.send(r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#);
        let r = mcp.next();
        assert_eq!(r.get("result"), Some(&parse(fixture).unwrap()), "{args:?}");
        let (code, _) = mcp.finish();
        assert_eq!(code, Some(0));
    }
}

// agent-tools-core Tests: an unknown value is refused at start, and --tools is mcp's alone.
#[test]
fn mcp_tools_takes_core_or_full() {
    for (args, says) in [
        (
            &["mcp", "--tools", "small"][..],
            "--tools takes core or full",
        ),
        (&["mcp", "--tools"][..], "--tools needs a value"),
        (&["--tools", "core", "state"][..], "--tools is for mcp only"),
    ] {
        let out = Command::new(env!("CARGO_BIN_EXE_vimma-ctl"))
            .args(args)
            .output()
            .unwrap();
        assert_eq!(out.status.code(), Some(2), "{args:?}");
        assert!(
            String::from_utf8_lossy(&out.stderr).contains(says),
            "{args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
    }
}

// agent-tools-core behaviour 5: an argument core does not list still reaches Vimma.
#[test]
fn a_core_read_still_takes_format() {
    let vimma = FakeVimma::answering(READ_RESULT);
    let mut mcp = Mcp::start_with(&vimma.profile, &[], &["--tools", "core"]);
    mcp.send(INIT);
    mcp.next();
    let r = mcp.call(2, "vimma_read_page", r#"{"tab":"12","format":"text"}"#);
    assert!(!is_error(&r), "{r}");
    assert!(content_texts(&r)[1].starts_with("<untrusted-web-content>"));
    mcp.finish();
}

// Spec: given the fake server answers, two text items, the header first. The connection is the
// agent role's, opened with agent-hello carrying the client's name.
#[test]
fn a_read_reaches_vimma_as_the_agent_role() {
    let vimma = FakeVimma::answering(READ_RESULT);
    let mut mcp = Mcp::start(&vimma.profile);
    mcp.send(INIT);
    mcp.next();
    let r = mcp.call(2, "vimma_read_page", r#"{"tab":"12","format":"text"}"#);
    assert!(!is_error(&r), "{r}");
    let texts = content_texts(&r);
    assert_eq!(texts.len(), 2);
    assert!(texts[0].starts_with("Untrusted web content from https://docs.rs/serde"));
    assert!(texts[0].contains("background"));
    assert!(texts[1].starts_with("<untrusted-web-content>"));

    let seen = vimma.seen();
    assert_eq!(seen.hellos.len(), 1);
    assert_eq!(
        str_of(&seen.hellos[0], "role"),
        "agent",
        "never the full role"
    );
    assert_eq!(
        seen.hellos[0].get("protocol").and_then(Value::as_u64),
        Some(2)
    );
    let hello = &seen.requests[0];
    assert_eq!(str_of(hello, "command"), "agent-hello");
    let client = hello.get("args").unwrap().get("client").unwrap();
    assert_eq!(str_of(client, "name"), "claude-code");
    assert_eq!(str_of(client, "version"), "2.1.0");
    let read = &seen.requests[1];
    assert_eq!(str_of(read, "command"), "agent-read");
    assert_eq!(
        read.get("args").unwrap().to_string(),
        r#"{"format":"text","tab":"12"}"#
    );
    // Every command an agent connection sent is an agent command.
    for r in &seen.requests {
        assert!(str_of(r, "command").starts_with("agent-"), "{r}");
    }
    let (code, _) = mcp.finish();
    assert_eq!(code, Some(0));
}

// Spec: given the fake server denies, the tool result is isError with the denial text and the
// process keeps running.
#[test]
fn a_denial_is_a_tool_error_and_the_server_goes_on() {
    let vimma = FakeVimma::start(Box::new(|req| {
        Some(format!(
            r#"{{"type":"response","id":{},"ok":false,"error":{{"code":"denied","message":"the user denied this request in Vimma","reason":"user"}}}}"#,
            id_of(req)
        ))
    }));
    let mut mcp = Mcp::start(&vimma.profile);
    mcp.send(INIT);
    mcp.next();
    let r = mcp.call(2, "vimma_open", r#"{"url":"https://docs.rs/serde"}"#);
    assert!(is_error(&r), "{r}");
    assert_eq!(
        content_texts(&r),
        ["The user denied this request in Vimma."]
    );
    let r = mcp.call(3, "vimma_tabs", "{}");
    assert!(is_error(&r));
    // One connection for both calls (decision 1): grants live as long as it does.
    assert_eq!(vimma.seen().hellos.len(), 1);
    let (code, _) = mcp.finish();
    assert_eq!(code, Some(0));
}

// Spec: given the fake server is protocol 1 only, a tool error saying Vimma is too old.
#[test]
fn a_protocol_1_vimma_is_too_old() {
    let profile = temp_profile();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    write_discovery(
        &profile,
        &format!(r#"{{"protocol":1,"port":{port},"token":"{TOKEN}","pid":1}}"#),
    );
    let mut mcp = Mcp::start(&profile);
    mcp.send(INIT);
    mcp.next();
    let r = mcp.call(2, "vimma_tabs", "{}");
    assert!(is_error(&r));
    assert!(
        content_texts(&r)[0].contains("this Vimma is too old for MCP (protocol 1): update Vimma"),
        "{r}"
    );
    let (code, _) = mcp.finish();
    assert_eq!(code, Some(0));
}

// Spec: given the discovery file without agent in roles, "MCP is off in Vimma: run :mcp on",
// without connecting.
#[test]
fn mcp_off_says_to_run_mcp_on_without_connecting() {
    let vimma = FakeVimma::answering("{}");
    write_discovery(&vimma.profile, &discovery_v2(vimma.port, r#"["full"]"#));
    let mut mcp = Mcp::start(&vimma.profile);
    mcp.send(INIT);
    mcp.next();
    let r = mcp.call(2, "vimma_tabs", "{}");
    assert!(is_error(&r));
    assert!(
        content_texts(&r)[0].starts_with("Vimma could not do it: MCP is off in Vimma: run :mcp on"),
        "{r}"
    );
    assert_eq!(
        vimma.seen().hellos,
        Vec::<Value>::new(),
        "no connection, so no full role either"
    );
    mcp.finish();
}

#[test]
fn role_off_at_the_hello_says_mcp_is_off() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let profile = temp_profile();
    write_discovery(&profile, &discovery_v2(port, r#"["agent"]"#));
    thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        let mut w = stream.try_clone().unwrap();
        let mut line = String::new();
        BufReader::new(stream).read_line(&mut line).unwrap();
        let _ = w.write_all(
            b"{\"type\":\"response\",\"id\":null,\"ok\":false,\"error\":{\"code\":\"role-off\",\"message\":\"MCP is off: run :mcp on\"}}\n",
        );
    });
    let mut mcp = Mcp::start(&profile);
    mcp.send(INIT);
    mcp.next();
    let r = mcp.call(2, "vimma_tabs", "{}");
    assert!(
        content_texts(&r)[0].starts_with("Vimma could not do it: MCP is off in Vimma"),
        "{r}"
    );
    mcp.finish();
}

#[test]
fn not_running_says_to_start_vimma() {
    let profile = temp_profile();
    let mut mcp = Mcp::start(&profile);
    mcp.send(INIT);
    mcp.next();
    let r = mcp.call(2, "vimma_tabs", "{}");
    assert!(is_error(&r));
    assert!(
        content_texts(&r)[0].starts_with("Vimma could not do it: Vimma is not running"),
        "{r}"
    );
    mcp.finish();
}

// Spec: given stdin EOF, exit 0 and the socket closed.
#[test]
fn stdin_eof_exits_0_and_closes_the_socket() {
    let vimma = FakeVimma::answering(r#"{"tabs":[]}"#);
    let mut mcp = Mcp::start(&vimma.profile);
    mcp.send(INIT);
    mcp.next();
    mcp.call(2, "vimma_tabs", "{}");
    let (code, stderr) = mcp.finish();
    assert_eq!(code, Some(0), "{stderr}");
    vimma.wait_for("the socket to close", |s| s.closed == 1);
}

// The connection dropped while a call waited: a tool error, and the next call reconnects. Both
// hellos carry the same session id, so Vimma gives the new connection the grant the dropped one
// held (docs/specs/mcp-session-grants.md S3, S4).
#[test]
fn a_dropped_connection_fails_the_waiting_call_and_the_next_call_reconnects() {
    let vimma = FakeVimma::start(Box::new(|req| match str_of(req, "command") {
        "agent-tabs" => Some(format!(
            r#"{{"type":"response","id":{},"ok":true,"result":{{"tabs":[]}}}}"#,
            id_of(req)
        )),
        _ => None,
    }));
    let mut mcp = Mcp::start(&vimma.profile);
    mcp.send(INIT);
    mcp.next();
    mcp.send(
        r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"vimma_open","arguments":{"url":"https://a.example/"}}}"#,
    );
    vimma.wait_for("the open", |s| s.requests.len() == 2);
    vimma.drop_connection();
    let r = mcp.next();
    assert_eq!(id_of(&r), 2);
    assert!(
        content_texts(&r)[0].starts_with("Vimma could not do it: the connection to Vimma closed"),
        "{r}"
    );
    let r = mcp.call(3, "vimma_tabs", "{}");
    assert!(!is_error(&r), "{r}");
    assert_eq!(vimma.seen().hellos.len(), 2);
    let sessions: Vec<String> = vimma
        .seen()
        .requests
        .iter()
        .filter(|r| str_of(r, "command") == "agent-hello")
        .map(|r| str_of(r.get("args").unwrap(), "session").to_string())
        .collect();
    assert_eq!(sessions.len(), 2);
    assert_eq!(sessions[0], sessions[1]);
    mcp.finish();
}

// mcp-session-grants S4: the session id is random per process, 64 lowercase hex characters.
#[test]
fn each_process_has_its_own_session_id() {
    let session = || {
        let vimma = FakeVimma::answering(r#"{"tabs":[]}"#);
        let mut mcp = Mcp::start(&vimma.profile);
        mcp.send(INIT);
        mcp.next();
        mcp.call(2, "vimma_tabs", "{}");
        mcp.finish();
        let hello = &vimma.seen().requests[0];
        str_of(hello.get("args").unwrap(), "session").to_string()
    };
    let (a, b) = (session(), session());
    for s in [&a, &b] {
        assert_eq!(s.len(), 64, "{s}");
        assert!(
            s.bytes()
                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)),
            "{s}"
        );
    }
    assert_ne!(a, b);
}

// MCP notifications/cancelled withdraws the question in Vimma (decision 17): agent-cancel with
// the request's id, and no response for the cancelled call.
#[test]
fn a_cancelled_call_withdraws_its_question_and_gets_no_response() {
    let vimma = FakeVimma::start(Box::new(|req| match str_of(req, "command") {
        "agent-cancel" => Some(format!(
            r#"{{"type":"response","id":{},"ok":true,"result":{{"cancelled":true}}}}"#,
            id_of(req)
        )),
        "agent-tabs" => Some(format!(
            r#"{{"type":"response","id":{},"ok":true,"result":{{"tabs":[]}}}}"#,
            id_of(req)
        )),
        _ => None,
    }));
    let mut mcp = Mcp::start(&vimma.profile);
    mcp.send(INIT);
    mcp.next();
    mcp.send(
        r#"{"jsonrpc":"2.0","id":"open-1","method":"tools/call","params":{"name":"vimma_open","arguments":{"url":"https://a.example/"}}}"#,
    );
    let seen = vimma.wait_for("the open", |s| s.requests.len() == 2);
    let open_id = id_of(&seen.requests[1]);
    mcp.send(
        r#"{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":"open-1","reason":"user pressed esc"}}"#,
    );
    let seen = vimma.wait_for("the cancel", |s| s.requests.len() == 3);
    let cancel = &seen.requests[2];
    assert_eq!(str_of(cancel, "command"), "agent-cancel");
    assert_eq!(
        cancel
            .get("args")
            .unwrap()
            .get("id")
            .and_then(Value::as_u64),
        Some(open_id)
    );
    // Vimma's late answer to the cancelled open is dropped: the next line is the tabs call's.
    vimma.push(&format!(
        r#"{{"type":"response","id":{open_id},"ok":false,"error":{{"code":"denied","message":"the request was cancelled","reason":"cancelled"}}}}"#
    ));
    let r = mcp.call(5, "vimma_tabs", "{}");
    assert_eq!(id_of(&r), 5);
    mcp.finish();
}

// Bad arguments never reach Vimma: no connection is even made for them.
#[test]
fn bad_arguments_never_reach_vimma() {
    let vimma = FakeVimma::answering("{}");
    let mut mcp = Mcp::start(&vimma.profile);
    mcp.send(INIT);
    mcp.next();
    let r = mcp.call(2, "vimma_open", r#"{"url":"file:///etc/passwd"}"#);
    assert!(is_error(&r));
    let r = mcp.call(3, "vimma_open", r#"{"url":"javascript:alert(1)"}"#);
    assert!(is_error(&r));
    assert_eq!(
        vimma.seen().hellos,
        Vec::<Value>::new(),
        "no connection was made"
    );
    mcp.finish();
}

// Nothing but protocol on stdout: garbage, an over-long line and binary bytes each get one
// JSON-RPC error line, notifications none, and the process still answers afterwards.
#[test]
fn stdout_carries_only_json_rpc_messages() {
    let profile = temp_profile();
    let mut mcp = Mcp::start(&profile);
    mcp.send("hello");
    assert!(mcp.next().get("error").is_some());
    let long = format!(
        r#"{{"jsonrpc":"2.0","id":1,"method":"ping","x":"{}"}}"#,
        "a".repeat(1 << 21)
    );
    mcp.send(&long);
    let r = mcp.next();
    assert_eq!(r.get("id"), Some(&Value::Null));
    assert!(r.get("error").is_some());
    {
        let stdin = mcp.stdin.as_mut().unwrap();
        stdin.write_all(b"\xff\xfe{\n").unwrap();
    }
    assert!(mcp.next().get("error").is_some());
    mcp.send(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#);
    mcp.send(r#"{"jsonrpc":"2.0","id":2,"method":"ping"}"#);
    let r = mcp.next();
    assert_eq!(id_of(&r), 2);
    let (code, stderr) = mcp.finish();
    assert_eq!(code, Some(0), "{stderr}");
}

// The token comes from the discovery file only: an environment variable or argument cannot
// supply one, and nothing in the output carries it.
#[test]
fn the_token_never_leaves_the_handshake() {
    let vimma = FakeVimma::answering(r#"{"tabs":[]}"#);
    let mut mcp = Mcp::start(&vimma.profile);
    mcp.send(INIT);
    mcp.next();
    let r = mcp.call(2, "vimma_tabs", "{}");
    assert!(!r.to_string().contains(TOKEN));
    let (_, stderr) = mcp.finish();
    assert!(!stderr.contains(TOKEN), "{stderr}");
}

// docs/specs/builtin-agent-cli.md C3: an agent CLI's vimma-ctl gets a one-time ticket and the
// port in its environment. It connects with the ticket alone, as the agent role, and never reads
// the discovery file, so it never holds the token.
#[test]
fn mcp_connects_with_a_ticket_from_the_environment() {
    let vimma = FakeVimma::with_ticket(Box::new(|req| {
        Some(format!(
            r#"{{"type":"response","id":{},"ok":true,"result":{{"tabs":[]}}}}"#,
            id_of(req)
        ))
    }));
    // A Vimma with the token, named by the profile's discovery file: never dialled.
    let other = FakeVimma::answering(r#"{"tabs":[]}"#);
    let port = vimma.port.to_string();
    let env = [
        ("VIMMA_AGENT_TICKET", TICKET),
        ("VIMMA_AGENT_PORT", port.as_str()),
    ];
    let mut mcp = Mcp::start_env(&other.profile, &env);
    mcp.send(INIT);
    mcp.next();
    let r = mcp.call(2, "vimma_tabs", "{}");
    assert!(!is_error(&r), "{r}");
    let seen = vimma.seen();
    assert_eq!(seen.hellos.len(), 1);
    assert_eq!(str_of(&seen.hellos[0], "role"), "agent");
    assert_eq!(str_of(&seen.hellos[0], "ticket"), ticket_id(TICKET));
    assert!(
        !seen.hellos[0].to_string().contains(TICKET),
        "the hello names only the id"
    );
    assert_eq!(str_of(&seen.auths[0], "ticket"), TICKET);
    assert_eq!(str_of(&seen.requests[0], "command"), "agent-hello");
    let session = seen.requests[0].get("args").unwrap().get("session");
    assert!(
        session.is_some(),
        "a reconnect keeps its connection by session id"
    );
    assert_eq!(str_of(&seen.requests[1], "command"), "agent-tabs");
    assert!(
        other.seen().hellos.is_empty(),
        "the token's Vimma was never dialled"
    );
    let (code, stderr) = mcp.finish();
    assert_eq!(code, Some(0), "{stderr}");
}

// The ticket reaches only the auth line of a server that proved it knows it: never stdout,
// stderr or a tool result, whether the connection works, is refused or the value is malformed.
#[test]
fn the_ticket_is_never_printed() {
    let vimma = FakeVimma::with_ticket(Box::new(|req| {
        Some(format!(
            r#"{{"type":"response","id":{},"ok":true,"result":{{"tabs":[]}}}}"#,
            id_of(req)
        ))
    }));
    let profile = temp_profile();
    let closed = TcpListener::bind("127.0.0.1:0").unwrap();
    let closed_port = closed.local_addr().unwrap().port().to_string();
    drop(closed);
    let good = vimma.port.to_string();
    let upper = TICKET.to_uppercase();
    let cases: [(&str, &str); 4] = [
        (TICKET, good.as_str()),
        (TICKET, closed_port.as_str()),
        (TICKET, "not-a-port"),
        (upper.as_str(), good.as_str()),
    ];
    for (ticket, port) in cases {
        let env = [("VIMMA_AGENT_TICKET", ticket), ("VIMMA_AGENT_PORT", port)];
        let mut mcp = Mcp::start_env(&profile, &env);
        mcp.send(INIT);
        let init = mcp.next();
        let r = mcp.call(2, "vimma_tabs", "{}");
        for text in [init.to_string(), r.to_string()] {
            assert!(!text.to_lowercase().contains(TICKET), "{port}: {text}");
        }
        let (_, stderr) = mcp.finish();
        assert!(!stderr.to_lowercase().contains(TICKET), "{port}: {stderr}");
    }
    // A malformed ticket or port is refused before any connection.
    assert_eq!(vimma.seen().hellos.len(), 1, "only the good case connected");
}

// A task Vimma ran has ended (stopped, or finished) when its ticket's port no longer listens:
// the model is told so, and never to turn MCP on, which would open Vimma to every local process.
#[test]
fn a_ticket_whose_task_ended_never_says_to_turn_on_mcp() {
    let profile = temp_profile();
    let closed = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = closed.local_addr().unwrap().port().to_string();
    drop(closed);
    for (ticket, port) in [(TICKET, port.as_str()), ("not-a-ticket", port.as_str())] {
        let env = [("VIMMA_AGENT_TICKET", ticket), ("VIMMA_AGENT_PORT", port)];
        let mut mcp = Mcp::start_env(&profile, &env);
        mcp.send(INIT);
        mcp.next();
        let r = mcp.call(2, "vimma_tabs", "{}");
        assert!(is_error(&r), "{r}");
        let text = &content_texts(&r)[0];
        assert!(!text.contains(":mcp on"), "{text}");
        assert!(text.contains("this task's connection to Vimma"), "{text}");
        mcp.finish();
    }
}

// S4 with the ticket as the key: a squatter on the port that cannot prove it knows the ticket
// sees the hello (the nonce and the ticket's id) and nothing more.
#[test]
fn a_ticket_handshake_proves_the_server_first() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port().to_string();
    let after = Arc::new(Mutex::new(Vec::<String>::new()));
    let sink = after.clone();
    thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        let mut w = stream.try_clone().unwrap();
        let mut reader = BufReader::new(stream);
        let mut hello = String::new();
        reader.read_line(&mut hello).unwrap();
        let nonce = str_of(&parse(hello.trim_end()).unwrap(), "nonce").to_string();
        // The squatter knows the token, not the ticket.
        let proof = vimma_ctl::protocol::challenge_proof(TOKEN, &nonce);
        let _ = w.write_all(
            format!("{{\"type\":\"challenge\",\"protocol\":2,\"proof\":\"{proof}\"}}\n").as_bytes(),
        );
        for line in reader.lines() {
            let Ok(line) = line else { break };
            sink.lock().unwrap().push(line);
        }
    });
    let profile = temp_profile();
    let env = [
        ("VIMMA_AGENT_TICKET", TICKET),
        ("VIMMA_AGENT_PORT", port.as_str()),
    ];
    let mut mcp = Mcp::start_env(&profile, &env);
    mcp.send(INIT);
    mcp.next();
    let r = mcp.call(2, "vimma_tabs", "{}");
    assert!(is_error(&r), "{r}");
    assert!(content_texts(&r)[0].contains("did not prove"), "{r}");
    mcp.finish();
    let after = after.lock().unwrap();
    assert!(after.is_empty(), "nothing after the hello: {after:?}");
}

#[test]
fn mcp_takes_no_arguments() {
    let out = Command::new(env!("CARGO_BIN_EXE_vimma-ctl"))
        .args(["mcp", "extra"])
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(2));
    assert!(String::from_utf8_lossy(&out.stderr).contains("mcp takes no arguments"));
    let out = Command::new(env!("CARGO_BIN_EXE_vimma-ctl"))
        .args(["--timeout", "3", "mcp"])
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(2));
    assert!(String::from_utf8_lossy(&out.stderr).contains("--timeout"));
}

/// stdin for the library's serve loop: lines sent through a channel; EOF when it is dropped.
struct ChannelInput {
    rx: Receiver<Vec<u8>>,
    buf: Vec<u8>,
}

impl Read for ChannelInput {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        if self.buf.is_empty() {
            match self.rx.recv() {
                Ok(bytes) => self.buf = bytes,
                Err(_) => return Ok(0),
            }
        }
        let n = out.len().min(self.buf.len());
        out[..n].copy_from_slice(&self.buf[..n]);
        self.buf.drain(..n);
        Ok(n)
    }
}

#[derive(Clone, Default)]
struct SharedOut(Arc<Mutex<Vec<u8>>>);

impl Write for SharedOut {
    fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(b);
        Ok(b.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl SharedOut {
    fn lines(&self) -> Vec<Value> {
        let text = String::from_utf8(self.0.lock().unwrap().clone()).unwrap();
        text.lines().map(|l| parse(l).unwrap()).collect()
    }

    fn wait_lines(&self, n: usize) -> Vec<Value> {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let lines = self.lines();
            if lines.len() >= n {
                return lines;
            }
            assert!(
                Instant::now() < deadline,
                "only {} lines: {lines:?}",
                lines.len()
            );
            thread::sleep(Duration::from_millis(10));
        }
    }
}

/// The serve loop in a thread, with `settings`; returns the input sender and the output.
fn serve_in_thread(profile: &Path, settings: Settings) -> (Sender<Vec<u8>>, SharedOut) {
    let (tx, rx) = mpsc::channel();
    let out = SharedOut::default();
    let mut writer = out.clone();
    let profile = profile.to_path_buf();
    thread::spawn(move || {
        let input = ChannelInput {
            rx,
            buf: Vec::new(),
        };
        let find = move || vimma_ctl::discovery::read_discovery(&profile).map_err(|e| e.0);
        serve(Box::new(input), &mut writer, &find, None, &settings)
    });
    (tx, out)
}

fn short(ping_every: Duration, answer_wait: Duration) -> Settings {
    Settings {
        ping_every,
        answer_wait,
        ..Settings::default()
    }
}

// Spec: given no request for a while, agent-ping was sent, so Vimma's 60 s idle limit never
// closes the connection (and its grants) between calls.
#[test]
fn an_idle_connection_is_kept_alive_with_agent_ping() {
    let vimma = FakeVimma::answering(r#"{"tabs":[]}"#);
    let (tx, out) = serve_in_thread(
        &vimma.profile,
        short(Duration::from_millis(200), Duration::from_secs(60)),
    );
    tx.send(format!("{INIT}\n").into_bytes()).unwrap();
    tx.send(
        br#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"vimma_tabs"}}
"#
        .to_vec(),
    )
    .unwrap();
    out.wait_lines(2);
    let seen = vimma.wait_for("two pings", |s| {
        s.requests
            .iter()
            .filter(|r| str_of(r, "command") == "agent-ping")
            .count()
            >= 2
    });
    assert_eq!(seen.hellos.len(), 1, "one connection, kept");
    // Pings never reach stdout.
    assert_eq!(out.lines().len(), 2);
    drop(tx);
}

// A call Vimma never answers ends as a tool error at the deadline, and its question is
// withdrawn.
#[test]
fn a_call_without_an_answer_ends_at_the_deadline() {
    let vimma = FakeVimma::start(Box::new(|req| match str_of(req, "command") {
        "agent-cancel" => Some(format!(
            r#"{{"type":"response","id":{},"ok":true,"result":{{"cancelled":true}}}}"#,
            id_of(req)
        )),
        _ => None,
    }));
    let (tx, out) = serve_in_thread(
        &vimma.profile,
        short(Duration::from_secs(30), Duration::from_millis(300)),
    );
    tx.send(format!("{INIT}\n").into_bytes()).unwrap();
    tx.send(
        br#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"vimma_tabs"}}
"#
        .to_vec(),
    )
    .unwrap();
    let lines = out.wait_lines(2);
    let r = &lines[1];
    assert_eq!(id_of(r), 2);
    assert!(
        content_texts(r)[0].starts_with("Vimma did not answer within"),
        "{r}"
    );
    vimma.wait_for("the withdrawal", |s| {
        s.requests
            .iter()
            .any(|r| str_of(r, "command") == "agent-cancel")
    });
    drop(tx);
}

// A timeout denial names how long the call waited.
#[test]
fn a_timeout_denial_names_the_wait() {
    let vimma = FakeVimma::start(Box::new(|req| {
        thread::sleep(Duration::from_millis(1100));
        Some(format!(
            r#"{{"type":"response","id":{},"ok":false,"error":{{"code":"denied","message":"no answer in Vimma in time; treated as denied","reason":"timeout"}}}}"#,
            id_of(req)
        ))
    }));
    let mut mcp = Mcp::start(&vimma.profile);
    mcp.send(INIT);
    mcp.next();
    let r = mcp.call(2, "vimma_tabs", "{}");
    assert_eq!(
        content_texts(&r),
        ["No answer in Vimma within 1 s; treated as denied. Ask the user before trying again."]
    );
    mcp.finish();
}

/// The note an older vimma-ctl adds for a Vimma of version 999.0.0.
fn older_note() -> String {
    format!(
        "This vimma-ctl ({}) is older than Vimma (999.0.0), so it offers fewer tools than Vimma \
         has. Tell the user to update vimma-ctl: it ships with Vimma, and the user guide's \
         \"Agent workspace\" section says where.",
        vimma_ctl::version::VERSION
    )
}

// Spec: docs/specs/ship-vimma-ctl.md, behaviour 4: agent-hello names this vimma-ctl's version,
// which is Vimma's version of the tree it was built from (surfer.json's displayVersion).
#[test]
fn agent_hello_names_this_vimma_ctl_version() {
    let surfer =
        fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../surfer.json"))
            .unwrap();
    let surfer = parse(&surfer).unwrap();
    let release = surfer
        .get("brands")
        .and_then(|b| b.get("vimma"))
        .and_then(|b| b.get("release"))
        .unwrap();
    let display = str_of(release, "displayVersion").to_string();
    assert_eq!(vimma_ctl::version::VERSION, display);

    let vimma = FakeVimma::answering(r#"{"tabs":[]}"#);
    let mut mcp = Mcp::start(&vimma.profile);
    mcp.send(INIT);
    mcp.next();
    mcp.call(2, "vimma_tabs", "{}");
    let hello = &vimma.seen().requests[0];
    assert_eq!(str_of(hello, "command"), "agent-hello");
    assert_eq!(str_of(hello.get("args").unwrap(), "ctl"), display);
    let (code, _) = mcp.finish();
    assert_eq!(code, Some(0));
}

// Spec: behaviour 5: a vimma-ctl older than the Vimma it reaches still serves its tools, and
// says so once, at the top of the first tool result after it connects.
#[test]
fn an_older_client_says_so_in_its_first_tool_result() {
    let vimma = FakeVimma::start_as(
        NEWER_WELCOME,
        Box::new(|req| {
            Some(format!(
                r#"{{"type":"response","id":{},"ok":true,"result":{{"tabs":[]}}}}"#,
                id_of(req)
            ))
        }),
    );
    let mut mcp = Mcp::start(&vimma.profile);
    mcp.send(INIT);
    mcp.next();
    let first = mcp.call(2, "vimma_tabs", "{}");
    assert!(!is_error(&first), "{first}");
    let texts = content_texts(&first);
    assert_eq!(texts.len(), 2, "{first}");
    assert_eq!(texts[0], older_note());
    assert!(texts[1].contains("no tabs"), "{first}");
    let second = mcp.call(3, "vimma_tabs", "{}");
    assert_eq!(
        content_texts(&second).len(),
        1,
        "only the first result: {second}"
    );
    let (code, _) = mcp.finish();
    assert_eq!(code, Some(0));
}

// Spec: behaviour 5: when the discovery file already names a newer Vimma, the server
// instructions say so too; without a version, or for a Vimma no newer, they are unchanged.
#[test]
fn the_instructions_name_an_older_client_when_the_discovery_file_does() {
    let instructions = |discovery: Option<String>| {
        let profile = temp_profile();
        if let Some(text) = discovery {
            write_discovery(&profile, &text);
        }
        let mut mcp = Mcp::start(&profile);
        mcp.send(INIT);
        let r = mcp.next();
        let text = str_of(r.get("result").unwrap(), "instructions").to_string();
        mcp.finish();
        text
    };
    let with_version = |version: &str| {
        Some(format!(
            r#"{{"protocol":2,"port":1,"token":"{TOKEN}","pid":1,"roles":["agent"],"version":"{version}"}}"#
        ))
    };
    assert_eq!(instructions(None), vimma_ctl::mcp::INSTRUCTIONS);
    assert_eq!(
        instructions(Some(discovery_v2(1, r#"["agent"]"#))),
        vimma_ctl::mcp::INSTRUCTIONS
    );
    assert_eq!(
        instructions(with_version(vimma_ctl::version::VERSION)),
        vimma_ctl::mcp::INSTRUCTIONS
    );
    assert_eq!(
        instructions(with_version("999.0.0")),
        format!("{} {}", vimma_ctl::mcp::INSTRUCTIONS, older_note())
    );
}

// Decision 40: calls past the 4 that Vimma takes in flight per connection wait here, and go out
// as answers come back, instead of reaching Vimma to be refused as `busy` (a model reads that as
// questions waiting for the user, and stops).
#[test]
fn calls_past_vimmas_four_in_flight_wait_here_and_all_run() {
    let vimma = FakeVimma::start(Box::new(|_| None));
    let (tx, out) = serve_in_thread(
        &vimma.profile,
        short(Duration::from_secs(30), Duration::from_secs(60)),
    );
    tx.send(format!("{INIT}\n").into_bytes()).unwrap();
    for id in 2..8 {
        tx.send(
            format!(
                "{{\"jsonrpc\":\"2.0\",\"id\":{id},\"method\":\"tools/call\",\"params\":{{\"name\":\"vimma_tabs\"}}}}\n"
            )
            .into_bytes(),
        )
        .unwrap();
    }
    let calls = |s: &Seen| -> Vec<u64> {
        s.requests
            .iter()
            .filter(|r| str_of(r, "command") == "agent-tabs")
            .map(id_of)
            .collect()
    };
    let seen = vimma.wait_for("four calls", |s| calls(s).len() >= 4);
    thread::sleep(Duration::from_millis(200));
    assert_eq!(calls(&vimma.seen()).len(), 4, "only 4 in flight: {seen:?}");
    // Answered one at a time, oldest first: each answer lets the next waiting call out.
    for i in 0..6 {
        let sent = vimma.wait_for("the next call", |s| calls(s).len() > i);
        let id = calls(&sent)[i];
        vimma.push(&format!(
            r#"{{"type":"response","id":{id},"ok":true,"result":{{"tabs":[]}}}}"#
        ));
        out.wait_lines(2 + i);
        assert!(calls(&vimma.seen()).len() <= i + 5, "at most 4 in flight");
    }
    let results: Vec<Value> = out
        .lines()
        .into_iter()
        .filter(|l| l.get("result").is_some() && id_of(l) >= 2)
        .collect();
    assert_eq!(results.len(), 6, "{results:?}");
    assert!(results.iter().all(|r| !is_error(r)), "{results:?}");
    drop(tx);
}

/// A `tools/call` of `vimma_tabs` with MCP id `id`, as a stdin line.
fn tabs_call(id: u64) -> Vec<u8> {
    format!(
        "{{\"jsonrpc\":\"2.0\",\"id\":{id},\"method\":\"tools/call\",\"params\":{{\"name\":\"vimma_tabs\"}}}}\n"
    )
    .into_bytes()
}

/// The control-protocol ids of the `command` requests the fake saw, in order.
fn sent(s: &Seen, command: &str) -> Vec<u64> {
    s.requests
        .iter()
        .filter(|r| str_of(r, "command") == command)
        .map(id_of)
        .collect()
}

/// An `ok` answer to `agent-tabs` request `id`.
fn tabs_answer(id: u64) -> String {
    format!(r#"{{"type":"response","id":{id},"ok":true,"result":{{"tabs":[]}}}}"#)
}

// Issue #693: Vimma counts a withdrawn call in flight until it answers it (an open waiting for
// its page, a long keys run), so a call sent in its place would be refused as `busy`. It
// waits here until Vimma's answer to the withdrawn one comes.
#[test]
fn a_withdrawn_call_counts_in_flight_until_vimma_answers_it() {
    let vimma = FakeVimma::start(Box::new(|_| None));
    let (tx, out) = serve_in_thread(
        &vimma.profile,
        short(Duration::from_secs(30), Duration::from_secs(60)),
    );
    tx.send(format!("{INIT}\n").into_bytes()).unwrap();
    out.wait_lines(1);
    for id in 2..6 {
        tx.send(tabs_call(id)).unwrap();
    }
    let seen = vimma.wait_for("four calls", |s| sent(s, "agent-tabs").len() == 4);
    let first = sent(&seen, "agent-tabs")[0];
    tx.send(
        br#"{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":2}}
"#
        .to_vec(),
    )
    .unwrap();
    vimma.wait_for("the withdrawal", |s| !sent(s, "agent-cancel").is_empty());
    tx.send(tabs_call(6)).unwrap();
    thread::sleep(Duration::from_millis(300));
    assert_eq!(
        sent(&vimma.seen(), "agent-tabs").len(),
        4,
        "the withdrawn call still runs in Vimma: the fifth waits here"
    );
    // Vimma answers the withdrawn call: its place goes to the waiting one.
    vimma.push(&format!(
        r#"{{"type":"response","id":{first},"ok":false,"error":{{"code":"denied","message":"the request was cancelled","reason":"cancelled"}}}}"#
    ));
    vimma.wait_for("the fifth call", |s| sent(s, "agent-tabs").len() == 5);
    assert_eq!(out.lines().len(), 1, "no result for the cancelled call");
    drop(tx);
}

// Issue #693: a call past its deadline fails here and is withdrawn, but Vimma still counts it
// until it answers, so the next call waits for that answer.
#[test]
fn an_expired_call_counts_in_flight_until_vimma_answers_it() {
    let vimma = FakeVimma::start(Box::new(|_| None));
    let (tx, out) = serve_in_thread(
        &vimma.profile,
        short(Duration::from_secs(30), Duration::from_millis(400)),
    );
    tx.send(format!("{INIT}\n").into_bytes()).unwrap();
    out.wait_lines(1);
    for id in 2..6 {
        tx.send(tabs_call(id)).unwrap();
    }
    let lines = out.wait_lines(5);
    assert!(lines[1..].iter().all(is_error), "the four ended: {lines:?}");
    let first = sent(&vimma.seen(), "agent-tabs")[0];
    tx.send(tabs_call(6)).unwrap();
    thread::sleep(Duration::from_millis(200));
    assert_eq!(
        sent(&vimma.seen(), "agent-tabs").len(),
        4,
        "Vimma has not answered the expired calls: the fifth waits here"
    );
    vimma.push(&tabs_answer(first));
    let seen = vimma.wait_for("the fifth call", |s| sent(s, "agent-tabs").len() == 5);
    vimma.push(&tabs_answer(sent(&seen, "agent-tabs")[4]));
    let lines = out.wait_lines(6);
    assert_eq!(id_of(&lines[5]), 6);
    assert!(!is_error(&lines[5]), "{:?}", lines[5]);
    drop(tx);
}

// Issue #693: Vimma counts an `agent-ping` in flight too: with a ping unanswered, only three
// calls go out, and the fourth waits for the ping's answer. A ping is not sent into a full
// connection, where Vimma would refuse it (and its idle limit waits while anything runs).
#[test]
fn an_unanswered_ping_counts_in_flight() {
    let vimma = FakeVimma::start_answering_pings(Box::new(|_| None));
    let (tx, out) = serve_in_thread(
        &vimma.profile,
        short(Duration::from_millis(300), Duration::from_secs(60)),
    );
    tx.send(format!("{INIT}\n").into_bytes()).unwrap();
    out.wait_lines(1);
    tx.send(tabs_call(2)).unwrap();
    let seen = vimma.wait_for("the call", |s| sent(s, "agent-tabs").len() == 1);
    vimma.push(&tabs_answer(sent(&seen, "agent-tabs")[0]));
    out.wait_lines(2);
    let seen = vimma.wait_for("a ping", |s| !sent(s, "agent-ping").is_empty());
    let ping = sent(&seen, "agent-ping")[0];
    for id in 3..7 {
        tx.send(tabs_call(id)).unwrap();
    }
    vimma.wait_for("three calls", |s| sent(s, "agent-tabs").len() >= 4);
    thread::sleep(Duration::from_millis(700));
    let seen = vimma.seen();
    assert_eq!(
        sent(&seen, "agent-tabs").len(),
        4,
        "the fourth waits: {seen:?}"
    );
    assert_eq!(
        sent(&seen, "agent-ping").len(),
        1,
        "no ping into a full connection"
    );
    vimma.push(&format!(
        r#"{{"type":"response","id":{ping},"ok":true,"result":{{}}}}"#
    ));
    vimma.wait_for("the fourth call", |s| sent(s, "agent-tabs").len() == 5);
    drop(tx);
}

// Decision 40: a cancelled call that waits here never reaches Vimma and gets no response.
#[test]
fn a_cancelled_held_call_never_reaches_vimma() {
    let vimma = FakeVimma::start(Box::new(|_| None));
    let (tx, out) = serve_in_thread(
        &vimma.profile,
        short(Duration::from_secs(30), Duration::from_secs(60)),
    );
    tx.send(format!("{INIT}\n").into_bytes()).unwrap();
    out.wait_lines(1);
    for id in 2..7 {
        tx.send(tabs_call(id)).unwrap();
    }
    let seen = vimma.wait_for("four calls", |s| sent(s, "agent-tabs").len() == 4);
    tx.send(
        br#"{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":6}}
"#
        .to_vec(),
    )
    .unwrap();
    thread::sleep(Duration::from_millis(100));
    for id in sent(&seen, "agent-tabs") {
        vimma.push(&tabs_answer(id));
    }
    let lines = out.wait_lines(5);
    thread::sleep(Duration::from_millis(300));
    let seen = vimma.seen();
    assert_eq!(
        sent(&seen, "agent-tabs").len(),
        4,
        "the held call never went out"
    );
    assert!(
        sent(&seen, "agent-cancel").is_empty(),
        "nothing to withdraw in Vimma"
    );
    assert_eq!(out.lines().len(), 5, "no response for it: {lines:?}");
    drop(tx);
}

// Decision 40: a held call has the same deadline as a sent one, and ends as a tool error
// without ever reaching Vimma.
#[test]
fn a_held_call_ends_at_its_deadline() {
    let vimma = FakeVimma::start(Box::new(|_| None));
    let (tx, out) = serve_in_thread(
        &vimma.profile,
        short(Duration::from_secs(30), Duration::from_millis(400)),
    );
    tx.send(format!("{INIT}\n").into_bytes()).unwrap();
    out.wait_lines(1);
    for id in 2..7 {
        tx.send(tabs_call(id)).unwrap();
    }
    let lines = out.wait_lines(6);
    let held = lines
        .iter()
        .find(|l| id_of(l) == 6)
        .expect("the held call's result");
    assert!(
        content_texts(held)[0].starts_with("Vimma did not answer within"),
        "{held}"
    );
    thread::sleep(Duration::from_millis(200));
    assert_eq!(
        sent(&vimma.seen(), "agent-tabs").len(),
        4,
        "it never went out"
    );
    drop(tx);
}

// Decision 40: at most 16 calls wait at once, sent and held together; the 17th is refused here.
#[test]
fn sixteen_calls_wait_at_most_sent_and_held_together() {
    let vimma = FakeVimma::start(Box::new(|_| None));
    let (tx, out) = serve_in_thread(
        &vimma.profile,
        short(Duration::from_secs(30), Duration::from_secs(60)),
    );
    tx.send(format!("{INIT}\n").into_bytes()).unwrap();
    out.wait_lines(1);
    for id in 2..19 {
        tx.send(tabs_call(id)).unwrap();
    }
    let lines = out.wait_lines(2);
    let refused = &lines[1];
    assert_eq!(id_of(refused), 18, "the 17th call: {refused}");
    assert!(
        content_texts(refused)[0].starts_with("Vimma could not do it: too many calls"),
        "{refused}"
    );
    thread::sleep(Duration::from_millis(200));
    assert_eq!(out.lines().len(), 2, "the other 16 wait");
    assert_eq!(
        sent(&vimma.seen(), "agent-tabs").len(),
        4,
        "4 sent, 12 held"
    );
    drop(tx);
}

// docs/specs/agent-browser-parity.md behaviour 12, P10: vimma_batch.

/// A Vimma for batches: an open gives tab 13, a read reads, a close closes and a cancel is taken;
/// `deny` is denied by the user, `refuse` refused with an error, anything else unanswered.
fn batch_vimma(deny: &'static str, refuse: &'static str) -> FakeVimma {
    FakeVimma::start(Box::new(move |req| {
        let id = id_of(req);
        let command = str_of(req, "command");
        let ok = |result: &str| {
            Some(format!(
                r#"{{"type":"response","id":{id},"ok":true,"result":{result}}}"#
            ))
        };
        if command == deny {
            return Some(format!(
                r#"{{"type":"response","id":{id},"ok":false,"error":{{"code":"denied","message":"the user denied this request in Vimma","reason":"user"}}}}"#
            ));
        }
        if command == refuse {
            return Some(format!(
                r#"{{"type":"response","id":{id},"ok":false,"error":{{"code":"failed","message":"no agent tab 13"}}}}"#
            ));
        }
        match command {
            "agent-open" => ok(r#"{"tab":"13"}"#),
            "agent-read" => ok(READ_RESULT),
            "agent-close" => ok(r#"{"closed":true}"#),
            "agent-cancel" => ok(r#"{"cancelled":true}"#),
            _ => None,
        }
    }))
}

/// The commands the fake saw after the hello, with their tabs.
fn steps_seen(seen: &Seen) -> Vec<String> {
    seen.requests
        .iter()
        .map(|r| {
            let command = str_of(r, "command").to_string();
            match r.get("args").and_then(|a| a.get("tab")) {
                Some(Value::String(tab)) => format!("{command} {tab}"),
                _ => command,
            }
        })
        .filter(|c| c != "agent-hello" && c != "agent-ping")
        .collect()
}

const OPEN_READ_CLOSE: &str = r#"{"steps":[{"tool":"vimma_open","args":{"url":"https://docs.rs/serde"}},{"tool":"vimma_read_page","args":{"format":"text"}},{"tool":"vimma_close_tab"}]}"#;

#[test]
fn a_batch_runs_each_step_as_its_own_call_in_order() {
    let vimma = batch_vimma("", "");
    let mut mcp = Mcp::start(&vimma.profile);
    mcp.send(INIT);
    mcp.next();
    let r = mcp.call(2, "vimma_batch", OPEN_READ_CLOSE);
    assert!(!is_error(&r), "{r}");
    // Each step is its own agent command, as if it came alone, and a step without a tab works
    // in the tab of the step before it: the one the open opened.
    assert_eq!(
        steps_seen(&vimma.seen()),
        ["agent-open", "agent-read 13", "agent-close 13"]
    );
    let texts = content_texts(&r);
    assert_eq!(texts[0], "[step 1 of 3: vimma_open]");
    assert!(texts[1].starts_with("Opened https://docs.rs/serde in tab 13"));
    assert_eq!(texts[2], "[step 2 of 3: vimma_read_page]");
    assert!(texts[3].starts_with("Untrusted web content from https://docs.rs/serde"));
    assert!(texts[4].starts_with("<untrusted-web-content>"));
    assert_eq!(texts[5], "[step 3 of 3: vimma_close_tab]");
    assert_eq!(texts[6], "Closed tab 13 of Vimma's agent workspace.");
    assert_eq!(texts.len(), 7, "{texts:?}");
    mcp.finish();
}

#[test]
fn a_step_is_sent_only_once_the_one_before_is_answered() {
    let held: Arc<Mutex<bool>> = Arc::new(Mutex::new(true));
    let gate = held.clone();
    let vimma = FakeVimma::start(Box::new(move |req| {
        let id = id_of(req);
        match str_of(req, "command") {
            "agent-open" if *gate.lock().unwrap() => None,
            "agent-read" => Some(format!(
                r#"{{"type":"response","id":{id},"ok":true,"result":{READ_RESULT}}}"#
            )),
            "agent-close" => Some(format!(
                r#"{{"type":"response","id":{id},"ok":true,"result":{{"closed":true}}}}"#
            )),
            _ => None,
        }
    }));
    let mut mcp = Mcp::start(&vimma.profile);
    mcp.send(INIT);
    mcp.next();
    mcp.send(&format!(
        r#"{{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{{"name":"vimma_batch","arguments":{OPEN_READ_CLOSE}}}}}"#
    ));
    let seen = vimma.wait_for("the open", |s| !steps_seen(s).is_empty());
    let open_id = id_of(seen.requests.last().unwrap());
    thread::sleep(Duration::from_millis(300));
    assert_eq!(
        steps_seen(&vimma.seen()),
        ["agent-open"],
        "nothing else yet"
    );
    *held.lock().unwrap() = false;
    vimma.push(&format!(
        r#"{{"type":"response","id":{open_id},"ok":true,"result":{{"tab":"13"}}}}"#
    ));
    let r = mcp.next();
    assert_eq!(id_of(&r), 2);
    assert!(!is_error(&r), "{r}");
    assert_eq!(
        steps_seen(&vimma.seen()),
        ["agent-open", "agent-read 13", "agent-close 13"]
    );
    mcp.finish();
}

// Behaviour 12: a denied step stops the batch; every earlier result is kept whole, the step
// that stopped it is named and the steps not run are listed, in behaviour 2's form.
#[test]
fn batch_keeps_earlier_results_on_denial() {
    let vimma = batch_vimma("agent-activate", "");
    let mut mcp = Mcp::start(&vimma.profile);
    mcp.send(INIT);
    mcp.next();
    let r = mcp.call(
        2,
        "vimma_batch",
        r#"{"steps":[{"tool":"vimma_open","args":{"url":"https://docs.rs/serde"}},{"tool":"vimma_read_page","args":{"format":"text"}},{"tool":"vimma_activate","args":{"label":"a"}},{"tool":"vimma_close_tab"},{"tool":"vimma_tabs"}]}"#,
    );
    assert!(is_error(&r), "{r}");
    assert_eq!(
        steps_seen(&vimma.seen()),
        ["agent-open", "agent-read 13", "agent-activate 13"],
        "nothing after the denied step reached Vimma"
    );
    let texts = content_texts(&r);
    assert_eq!(texts[0], "[step 1 of 5: vimma_open]");
    assert!(texts[1].starts_with("Opened https://docs.rs/serde in tab 13"));
    assert_eq!(texts[2], "[step 2 of 5: vimma_read_page]");
    assert!(texts[4].contains("Serde is a framework."), "kept whole");
    assert_eq!(
        texts[5],
        "[step 3 of 5: vimma_activate, which stopped the batch]"
    );
    assert_eq!(texts[6], "The user denied this request in Vimma.");
    assert_eq!(
        texts[7],
        "step 3 of 5 (vimma_activate) did not succeed, so steps 4 to 5 (vimma_close_tab, \
         vimma_tabs) were not run: act on step 3's result above before you call them again"
    );
    assert_eq!(texts.len(), 8, "{texts:?}");
    mcp.finish();
}

#[test]
fn an_error_midway_stops_the_batch() {
    let vimma = batch_vimma("", "agent-read");
    let mut mcp = Mcp::start(&vimma.profile);
    mcp.send(INIT);
    mcp.next();
    let r = mcp.call(2, "vimma_batch", OPEN_READ_CLOSE);
    assert!(is_error(&r), "{r}");
    assert_eq!(steps_seen(&vimma.seen()), ["agent-open", "agent-read 13"]);
    let texts = content_texts(&r);
    assert_eq!(
        texts[2],
        "[step 2 of 3: vimma_read_page, which stopped the batch]"
    );
    assert!(texts[3].contains("no agent tab 13"), "{}", texts[3]);
    assert_eq!(
        texts.last().unwrap(),
        "step 2 of 3 (vimma_read_page) did not succeed, so step 3 (vimma_close_tab) was not \
         run: act on step 2's result above before you call it again"
    );
    mcp.finish();
}

#[test]
fn a_last_step_that_fails_says_every_step_ran() {
    let vimma = batch_vimma("agent-close", "");
    let mut mcp = Mcp::start(&vimma.profile);
    mcp.send(INIT);
    mcp.next();
    let r = mcp.call(2, "vimma_batch", OPEN_READ_CLOSE);
    assert!(is_error(&r), "{r}");
    assert_eq!(
        content_texts(&r).last().unwrap(),
        "step 3 of 3 (vimma_close_tab), the last, did not succeed: act on its result above"
    );
    mcp.finish();
}

// P10: a step that cannot go in a batch, a nested batch, too many steps or a step with bad
// arguments refuses the whole batch before anything reaches Vimma.
#[test]
fn a_batch_that_cannot_run_never_reaches_vimma() {
    let vimma = batch_vimma("", "");
    let mut mcp = Mcp::start(&vimma.profile);
    mcp.send(INIT);
    mcp.next();
    let open = r#"{"tool":"vimma_open","args":{"url":"https://docs.rs/serde"}}"#;
    let one = |step: &str| format!(r#"{{"steps":[{open},{step}]}}"#);
    let cases = [
        (
            one(&format!(
                r#"{{"tool":"vimma_batch","args":{{"steps":[{open}]}}}}"#
            )),
            "step 2: vimma_batch cannot run inside a batch",
        ),
        (
            one(r#"{"tool":"vimma_show","args":{"tab":"13"}}"#),
            "step 2: vimma_show cannot run inside a batch",
        ),
        (
            one(r#"{"tool":"vimma_bookmarklet","args":{"tab":"13","name":"x"}}"#),
            "step 2: vimma_bookmarklet cannot run inside a batch",
        ),
        (
            one(r#"{"tool":"vimma_api_propose","args":{}}"#),
            "step 2: vimma_api_propose cannot run inside a batch",
        ),
        (
            one(r#"{"tool":"vimma_api_record","args":{"action":"stop"}}"#),
            "step 2: vimma_api_record cannot run inside a batch",
        ),
        // agent-browser-parity P23: a plan asks the user every time, so it is called alone.
        (
            one(r#"{"tool":"vimma_plan","args":{"task":"x","sites":["a.example"]}}"#),
            "step 2: vimma_plan cannot run inside a batch",
        ),
        (
            one(r#"{"tool":"vimma_send_keys"}"#),
            "step 2: there is no tool vimma_send_keys",
        ),
        (
            one(r#"{"tool":"vimma_open","args":{"url":"file:///etc/passwd"}}"#),
            "step 2 (vimma_open): url must be http or https",
        ),
        (
            one(r#"{"tool":"vimma_tabs","label":"a"}"#),
            "step 2: unknown field \"label\"",
        ),
        (
            r#"{"steps":[{"tool":"vimma_read_page"}]}"#.to_string(),
            "step 1 (vimma_read_page): tab must be given",
        ),
        (
            r#"{"steps":[]}"#.to_string(),
            "steps must hold 1 to 20 steps",
        ),
        (
            format!(r#"{{"steps":[{}]}}"#, vec![open; 21].join(",")),
            "steps must hold 1 to 20 steps",
        ),
        ("{}".to_string(), "steps must hold 1 to 20 steps"),
        (
            format!(r#"{{"steps":[{open}],"tab":"13"}}"#),
            "unknown argument \"tab\"",
        ),
    ];
    for (n, (arguments, says)) in cases.iter().enumerate() {
        let id = u32::try_from(n).unwrap() + 2;
        let r = mcp.call(id, "vimma_batch", arguments);
        assert!(is_error(&r), "{arguments}: {r}");
        let text = &content_texts(&r)[0];
        assert!(
            text.starts_with("Vimma could not do it: the arguments were refused (")
                && (text.ends_with("): correct them and call vimma_batch again.")
                    || text.ends_with("): call it alone."))
                && text.contains(says),
            "{arguments}: {text}"
        );
    }
    assert_eq!(
        vimma.seen().hellos,
        Vec::<Value>::new(),
        "no connection was made"
    );
    mcp.finish();
}

// P10: the batch's time limit: no step starts once it has run that long; the steps not run are
// listed.
#[test]
fn a_batch_starts_no_step_after_its_time_runs_out() {
    let vimma = FakeVimma::start(Box::new(|req| {
        let id = id_of(req);
        match str_of(req, "command") {
            "agent-open" => Some(format!(
                r#"{{"type":"response","id":{id},"ok":true,"result":{{"tab":"13"}}}}"#
            )),
            "agent-read" => {
                thread::sleep(Duration::from_millis(400));
                Some(format!(
                    r#"{{"type":"response","id":{id},"ok":true,"result":{READ_RESULT}}}"#
                ))
            }
            "agent-close" => Some(format!(
                r#"{{"type":"response","id":{id},"ok":true,"result":{{"closed":true}}}}"#
            )),
            _ => None,
        }
    }));
    let (tx, out) = serve_in_thread(
        &vimma.profile,
        Settings {
            batch_time: Duration::from_millis(300),
            ..Settings::default()
        },
    );
    tx.send(format!("{INIT}\n").into_bytes()).unwrap();
    tx.send(
        format!(
            r#"{{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{{"name":"vimma_batch","arguments":{OPEN_READ_CLOSE}}}}}
"#
        )
        .into_bytes(),
    )
    .unwrap();
    let lines = out.wait_lines(2);
    let r = &lines[1];
    assert!(is_error(r), "{r}");
    assert_eq!(steps_seen(&vimma.seen()), ["agent-open", "agent-read 13"]);
    assert_eq!(
        content_texts(r).last().unwrap(),
        "the batch ran out of its 0.3 s after step 2 of 3, so step 3 (vimma_close_tab) was not \
         run: call it again"
    );
    drop(tx);
}

/// A Vimma whose `agent-open` is denied as a used-up rate `busy` times, with `retryAfter` of
/// `retry_ms`, before it opens tab 13; reads and closes succeed.
fn rate_vimma(busy: usize, retry_ms: u64) -> FakeVimma {
    let mut denied = 0;
    FakeVimma::start(Box::new(move |req| {
        let id = id_of(req);
        let ok = |result: &str| {
            Some(format!(
                r#"{{"type":"response","id":{id},"ok":true,"result":{result}}}"#
            ))
        };
        match str_of(req, "command") {
            "agent-open" if denied < busy => {
                denied += 1;
                Some(format!(
                    r#"{{"type":"response","id":{id},"ok":false,"error":{{"code":"denied","message":"more than 30 loads a minute","reason":"busy","retryAfter":{retry_ms}}}}}"#
                ))
            }
            "agent-open" => ok(r#"{"tab":"13"}"#),
            "agent-read" => ok(READ_RESULT),
            "agent-close" => ok(r#"{"closed":true}"#),
            "agent-cancel" => ok(r#"{"cancelled":true}"#),
            _ => None,
        }
    }))
}

// docs/specs/agent-act-by-match.md behaviour 21: a step denied for a used-up rate waits for
// the rate's window inside the batch's time, and is sent again as a call of its own, through
// every check again; the batch then goes on and says how long it waited.
#[test]
fn a_batch_waits_out_a_used_up_rate_and_sends_the_step_again() {
    let vimma = rate_vimma(1, 400);
    let (tx, out) = serve_in_thread(&vimma.profile, Settings::default());
    tx.send(format!("{INIT}\n").into_bytes()).unwrap();
    let started = Instant::now();
    tx.send(
        format!(
            r#"{{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{{"name":"vimma_batch","arguments":{OPEN_READ_CLOSE}}}}}
"#
        )
        .into_bytes(),
    )
    .unwrap();
    let lines = out.wait_lines(2);
    let r = &lines[1];
    assert!(!is_error(r), "{r}");
    assert!(started.elapsed() >= Duration::from_millis(400));
    assert_eq!(
        steps_seen(&vimma.seen()),
        [
            "agent-open",
            "agent-open",
            "agent-read 13",
            "agent-close 13"
        ]
    );
    assert_eq!(
        content_texts(r).last().unwrap(),
        "[the batch waited 0.4 s in all for Vimma's per-minute limits]"
    );
    drop(tx);
}

// Behaviour 21: a rate whose window opens after the batch's time stops the batch at that step,
// with the rate's refusal, and nothing more is sent.
#[test]
fn a_batch_stops_at_a_rate_it_cannot_wait_out_in_its_time() {
    let vimma = rate_vimma(9, 60_000);
    let (tx, out) = serve_in_thread(
        &vimma.profile,
        Settings {
            batch_time: Duration::from_secs(5),
            ..Settings::default()
        },
    );
    tx.send(format!("{INIT}\n").into_bytes()).unwrap();
    tx.send(
        format!(
            r#"{{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{{"name":"vimma_batch","arguments":{OPEN_READ_CLOSE}}}}}
"#
        )
        .into_bytes(),
    )
    .unwrap();
    let lines = out.wait_lines(2);
    let r = &lines[1];
    assert!(is_error(r), "{r}");
    assert_eq!(steps_seen(&vimma.seen()), ["agent-open"]);
    let texts = content_texts(r);
    assert_eq!(
        texts[0],
        "[step 1 of 3: vimma_open, which stopped the batch]"
    );
    assert!(texts[1].contains("60 s"), "{texts:?}");
    drop(tx);
}

// Behaviour 21: only a page tool's rate is waited for. A service call's busy with retryAfter
// can be the loop breaker's or a service's pause (agent-apis behaviour 49), whose text the model
// must read, so it stops the batch at once and is sent once.
#[test]
fn a_service_call_s_busy_is_not_waited_for() {
    let vimma = FakeVimma::start(Box::new(|req| {
        let id = id_of(req);
        match str_of(req, "command") {
            "agent-api-call" => Some(format!(
                r#"{{"type":"response","id":{id},"ok":false,"error":{{"code":"denied","message":"the same read again: stop and look at what it returned","reason":"busy","retryAfter":300}}}}"#
            )),
            _ => None,
        }
    }));
    let (tx, out) = serve_in_thread(&vimma.profile, Settings::default());
    tx.send(format!("{INIT}\n").into_bytes()).unwrap();
    tx.send(
        br#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"vimma_batch","arguments":{"steps":[{"tool":"vimma_api_call","args":{"service":"github","operation":"issues/get"}},{"tool":"vimma_tabs"}]}}}
"#
        .to_vec(),
    )
    .unwrap();
    let lines = out.wait_lines(2);
    let r = &lines[1];
    assert!(is_error(r), "{r}");
    assert_eq!(steps_seen(&vimma.seen()), ["agent-api-call"]);
    assert!(
        !content_texts(r).iter().any(|t| t.contains("waited")),
        "{r}"
    );
    drop(tx);
}

// Behaviour 21: a batch cancelled while it waits for a rate sends nothing more and answers
// nothing.
#[test]
fn a_batch_cancelled_while_it_waits_for_a_rate_sends_no_more() {
    let vimma = rate_vimma(1, 500);
    let (tx, out) = serve_in_thread(&vimma.profile, Settings::default());
    tx.send(format!("{INIT}\n").into_bytes()).unwrap();
    tx.send(
        format!(
            r#"{{"jsonrpc":"2.0","id":"b-1","method":"tools/call","params":{{"name":"vimma_batch","arguments":{OPEN_READ_CLOSE}}}}}
"#
        )
        .into_bytes(),
    )
    .unwrap();
    vimma.wait_for("the first open", |s| steps_seen(s).len() == 1);
    tx.send(
        br#"{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":"b-1"}}
"#
        .to_vec(),
    )
    .unwrap();
    thread::sleep(Duration::from_millis(900));
    assert_eq!(steps_seen(&vimma.seen()), ["agent-open"]);
    assert_eq!(out.lines().len(), 1, "only the initialize result");
    drop(tx);
}

// Behaviour 18, end to end: each's steps reach Vimma one by one, a value's words in each.
#[test]
fn each_sends_one_call_a_step_and_value() {
    let vimma = batch_vimma("", "");
    let mut mcp = Mcp::start(&vimma.profile);
    mcp.send(INIT);
    mcp.next();
    let r = mcp.call(
        2,
        "vimma_batch",
        r#"{"steps":[{"tool":"vimma_open","args":{"url":"https://docs.rs/{crate}"}},{"tool":"vimma_close_tab"}],"each":[{"crate":"serde"},{"crate":"rand"}],"return":"last"}"#,
    );
    assert!(!is_error(&r), "{r}");
    let urls: Vec<String> = vimma
        .seen()
        .requests
        .iter()
        .filter(|q| str_of(q, "command") == "agent-open")
        .map(|q| str_of(q.get("args").unwrap(), "url").to_string())
        .collect();
    assert_eq!(urls, ["https://docs.rs/serde", "https://docs.rs/rand"]);
    assert_eq!(
        steps_seen(&vimma.seen()),
        [
            "agent-open",
            "agent-close 13",
            "agent-open",
            "agent-close 13"
        ]
    );
    assert_eq!(
        content_texts(&r)[..3],
        [
            "[step 1 of 4: vimma_open, done]",
            "[step 2 of 4: vimma_close_tab, done]",
            "[step 3 of 4: vimma_open, done]",
        ]
    );
}

// A cancelled batch withdraws the question of the step it waits on, sends no response and runs
// no further step.
#[test]
fn a_cancelled_batch_withdraws_its_step_and_runs_no_more() {
    let vimma = FakeVimma::start(Box::new(|req| {
        let id = id_of(req);
        match str_of(req, "command") {
            "agent-open" => Some(format!(
                r#"{{"type":"response","id":{id},"ok":true,"result":{{"tab":"13"}}}}"#
            )),
            "agent-cancel" => Some(format!(
                r#"{{"type":"response","id":{id},"ok":true,"result":{{"cancelled":true}}}}"#
            )),
            "agent-tabs" => Some(format!(
                r#"{{"type":"response","id":{id},"ok":true,"result":{{"tabs":[]}}}}"#
            )),
            _ => None,
        }
    }));
    let mut mcp = Mcp::start(&vimma.profile);
    mcp.send(INIT);
    mcp.next();
    mcp.send(&format!(
        r#"{{"jsonrpc":"2.0","id":"b-1","method":"tools/call","params":{{"name":"vimma_batch","arguments":{OPEN_READ_CLOSE}}}}}"#
    ));
    let seen = vimma.wait_for("the read", |s| steps_seen(s).len() == 2);
    let read_id = id_of(seen.requests.last().unwrap());
    mcp.send(
        r#"{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":"b-1"}}"#,
    );
    let seen = vimma.wait_for("the cancel", |s| steps_seen(s).len() == 3);
    let cancel = seen.requests.last().unwrap();
    assert_eq!(str_of(cancel, "command"), "agent-cancel");
    assert_eq!(
        cancel
            .get("args")
            .unwrap()
            .get("id")
            .and_then(Value::as_u64),
        Some(read_id)
    );
    vimma.push(&format!(
        r#"{{"type":"response","id":{read_id},"ok":true,"result":{READ_RESULT}}}"#
    ));
    let r = mcp.call(5, "vimma_tabs", "{}");
    assert_eq!(id_of(&r), 5, "no response for the cancelled batch");
    assert_eq!(
        steps_seen(&vimma.seen()),
        ["agent-open", "agent-read 13", "agent-cancel", "agent-tabs"],
        "no step after the cancel"
    );
    mcp.finish();
}

// Review finding: a step held here behind other calls when the batch's time runs out is not
// sent; the batch ends as out of time.
#[test]
fn a_held_step_is_not_sent_after_the_batch_s_time_runs_out() {
    let vimma = FakeVimma::start(Box::new(|req| {
        let id = id_of(req);
        match str_of(req, "command") {
            "agent-open" => Some(format!(
                r#"{{"type":"response","id":{id},"ok":true,"result":{{"tab":"13"}}}}"#
            )),
            "agent-read" => Some(format!(
                r#"{{"type":"response","id":{id},"ok":true,"result":{READ_RESULT}}}"#
            )),
            // The withdrawn call is answered as cancelled with its withdrawal.
            "agent-cancel" => {
                let of = req
                    .get("args")
                    .and_then(|a| a.get("id"))
                    .and_then(Value::as_u64)
                    .unwrap();
                Some(format!(
                    "{{\"type\":\"response\",\"id\":{id},\"ok\":true,\"result\":{{\"cancelled\":true}}}}\n{{\"type\":\"response\",\"id\":{of},\"ok\":false,\"error\":{{\"code\":\"denied\",\"message\":\"the request was cancelled\",\"reason\":\"cancelled\"}}}}"
                ))
            }
            _ => None,
        }
    }));
    let (tx, out) = serve_in_thread(
        &vimma.profile,
        Settings {
            max_in_flight: 1,
            batch_time: Duration::from_millis(300),
            ..Settings::default()
        },
    );
    tx.send(format!("{INIT}\n").into_bytes()).unwrap();
    out.wait_lines(1);
    tx.send(
        format!(
            r#"{{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{{"name":"vimma_batch","arguments":{OPEN_READ_CLOSE}}}}}
"#
        )
        .into_bytes(),
    )
    .unwrap();
    // A call that holds Vimma's one place: the batch's next step waits here behind it.
    tx.send(tabs_call(3)).unwrap();
    vimma.wait_for("the tabs call", |s| {
        steps_seen(s).iter().any(|c| c == "agent-tabs")
    });
    thread::sleep(Duration::from_millis(400));
    tx.send(
        br#"{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":3}}
"#
        .to_vec(),
    )
    .unwrap();
    let lines = out.wait_lines(2);
    let r = &lines[1];
    assert_eq!(id_of(r), 2, "{r}");
    assert!(is_error(r), "{r}");
    assert!(
        content_texts(r)
            .last()
            .unwrap()
            .starts_with("the batch ran out of its 0.3 s after step 1 of 3"),
        "{r}"
    );
    thread::sleep(Duration::from_millis(200));
    assert!(
        !steps_seen(&vimma.seen())
            .iter()
            .any(|c| c.starts_with("agent-read")),
        "{:?}",
        steps_seen(&vimma.seen())
    );
    drop(tx);
}

/// A `tools/call` of `vimma_activate` on tab 3 with MCP id `id`, as a stdin line.
fn activate_call(id: u64) -> Vec<u8> {
    format!(
        "{{\"jsonrpc\":\"2.0\",\"id\":{id},\"method\":\"tools/call\",\"params\":{{\"name\":\"vimma_activate\",\"arguments\":{{\"tab\":\"3\",\"label\":\"sd\"}}}}}}\n"
    )
    .into_bytes()
}

/// A fake Vimma that takes every request and answers only `agent-cancel`.
fn silent_vimma() -> FakeVimma {
    FakeVimma::start(Box::new(|req| match str_of(req, "command") {
        "agent-cancel" => Some(format!(
            r#"{{"type":"response","id":{},"ok":true,"result":{{"cancelled":true}}}}"#,
            id_of(req)
        )),
        _ => None,
    }))
}

// agent-browser-parity-2 behaviour 17: a click that reached Vimma and got no answer before the
// wait ended may have run, so the agent is told to check the tab, not that it was denied.
#[test]
fn an_acting_call_whose_wait_ended_may_have_run() {
    let vimma = silent_vimma();
    let (tx, out) = serve_in_thread(
        &vimma.profile,
        short(Duration::from_secs(30), Duration::from_millis(300)),
    );
    tx.send(format!("{INIT}\n").into_bytes()).unwrap();
    tx.send(activate_call(2)).unwrap();
    let lines = out.wait_lines(2);
    assert_eq!(id_of(&lines[1]), 2);
    let t = &content_texts(&lines[1])[0];
    assert!(
        t.starts_with("Vimma did not answer within 0 s after the request was sent"),
        "{t}"
    );
    assert!(t.contains("so this vimma_activate may have run"), "{t}");
    assert!(t.contains("on tab 3"), "{t}");
    assert!(!t.contains("denied"), "{t}");
    drop(tx);
}

// Behaviour 17: the connection closed after a click was sent: it may have run.
#[test]
fn an_acting_call_whose_connection_closed_may_have_run() {
    let vimma = silent_vimma();
    let mut mcp = Mcp::start(&vimma.profile);
    mcp.send(INIT);
    mcp.next();
    mcp.send(
        r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"vimma_activate","arguments":{"tab":"3","label":"sd"}}}"#,
    );
    vimma.wait_for("the click", |s| sent(s, "agent-activate").len() == 1);
    vimma.drop_connection();
    let r = mcp.next();
    assert_eq!(id_of(&r), 2);
    let t = &content_texts(&r)[0];
    assert!(t.starts_with("The connection to Vimma closed after"), "{t}");
    assert!(t.contains("so this vimma_activate may have run"), "{t}");
    assert!(!t.contains("try again"), "{t}");
    mcp.finish();
}

// Behaviour 17: a click held here behind another, never sent, did nothing and says so as before.
#[test]
fn a_held_acting_call_keeps_its_wording() {
    let vimma = silent_vimma();
    let settings = Settings {
        max_in_flight: 1,
        ..short(Duration::from_secs(30), Duration::from_millis(300))
    };
    let (tx, out) = serve_in_thread(&vimma.profile, settings);
    tx.send(format!("{INIT}\n").into_bytes()).unwrap();
    tx.send(activate_call(2)).unwrap();
    tx.send(activate_call(3)).unwrap();
    let lines = out.wait_lines(3);
    assert_eq!(
        sent(&vimma.seen(), "agent-activate").len(),
        1,
        "one was sent"
    );
    let text_of = |id| {
        let line = lines.iter().find(|l| id_of(l) == id).unwrap();
        content_texts(line)[0].clone()
    };
    assert!(text_of(2).contains("may have run"), "{}", text_of(2));
    assert_eq!(
        text_of(3),
        "Vimma did not answer within 0 s; treated as denied."
    );
    drop(tx);
}

// Behaviour 17: a batch whose click lost its answer names that step and the check.
#[test]
fn a_batch_step_whose_answer_was_lost_names_it() {
    let vimma = silent_vimma();
    let (tx, out) = serve_in_thread(
        &vimma.profile,
        short(Duration::from_secs(30), Duration::from_millis(300)),
    );
    tx.send(format!("{INIT}\n").into_bytes()).unwrap();
    tx.send(
        br#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"vimma_batch","arguments":{"steps":[{"tool":"vimma_activate","args":{"tab":"3","label":"sd"}},{"tool":"vimma_activate","args":{"tab":"3","label":"sf"}}]}}}
"#
        .to_vec(),
    )
    .unwrap();
    let lines = out.wait_lines(2);
    assert!(is_error(&lines[1]), "{:?}", lines[1]);
    let texts = content_texts(&lines[1]);
    assert!(
        texts[1].contains("so this vimma_activate may have run"),
        "{texts:?}"
    );
    assert_eq!(
        texts.last().unwrap(),
        "step 1 of 2 (vimma_activate) got no answer and may have run, so step 2 \
         (vimma_activate) was not run: check with vimma_elements or vimma_read_page on step 1's \
         tab whether it ran before you call it again"
    );
    assert_eq!(sent(&vimma.seen(), "agent-activate").len(), 1);
    drop(tx);
}
