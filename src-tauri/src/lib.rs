//! DevEco Code Desktop 的库层。
//!
//! 拆成库的目的：主进程（Tauri）与无头自检程序（`deveco-selftest`）共用同一套
//! 逻辑，自检覆盖的代码就是线上真正跑的代码。

pub mod backend;
pub mod bundled_cli;
pub mod cli;
pub mod cli_config;
pub mod config;
pub mod device;
pub mod device_skill;
pub mod events;
pub mod fonts;
pub mod git;
pub mod http;
pub mod notify;
pub mod preview;
pub mod relay;
pub mod server;
pub mod sse;
pub mod supervise;
