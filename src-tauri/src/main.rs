//! 桌面主进程：拉起并监管本机 CLI、承载 React 三栏界面、把 Agent 事件转成系统通知。
//!
//! Tauri 只负责窗口、菜单栏、SSE 中继和后端生命周期；聊天与会话界面位于 `ui/`，
//! 所有 CLI 请求经 `ipc::server_request` 代理。

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use deveco_desktop::{
    bundled_cli,
    config::Config,
    events::{classify, render, Notice},
    notify::{should_notify, Debouncer, DEBOUNCE_WINDOW},
    relay::{SseBatchBuffer, SSE_BATCH_INTERVAL},
    server,
    sse::{self, SseEvent},
    supervise::{self, Phase, Supervisor},
};
use serde::Serialize;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_notification::NotificationExt;

mod ipc;
mod menubar;
mod terminal;
mod voice;
mod windrag;

#[derive(Clone, Serialize)]
struct StatusPayload {
    message: String,
    detail: Option<String>,
    error: bool,
}

fn main() {
    init_logging();
    install_signal_handlers();
    log::info!(
        "启动环境：DEVECO_DESKTOP_DIR={:?}",
        std::env::var("DEVECO_DESKTOP_DIR").ok()
    );

    let app = tauri::Builder::default()
        .manage(ServerGroup::default())
        .manage(ipc::ServerConn::default())
        .manage(ipc::SettingsState::default())
        .manage(ipc::BackendCtl::default())
        .manage(ipc::DeviceAwakeState::default())
        .manage(terminal::TerminalManager::default())
        .manage(voice::VoiceState::default())
        .manage(UiVisibility::default())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            focus_main(app);
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        // 记住窗口大小/位置，下次启动恢复
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .invoke_handler(tauri::generate_handler![
            set_ui_visibility,
            ipc::server_request,
            ipc::cli_config_read,
            ipc::cli_config_sources,
            ipc::cli_config_save,
            ipc::cli_config_reveal_secret,
            ipc::cli_config_backups,
            ipc::cli_config_restore,
            ipc::open_url,
            ipc::startup_directory,
            ipc::path_exists,
            ipc::pick_workspace_folder,
            ipc::list_font_families,
            ipc::get_settings,
            ipc::save_settings,
            ipc::probe_cli,
            ipc::open_path,
            ipc::reveal_path,
            ipc::quick_look_thumbnail,
            ipc::read_local_image,
            ipc::copy_image,
            ipc::save_image,
            ipc::restart_app,
            terminal::terminal_open,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_close,
            voice::voice_status,
            voice::voice_locales,
            voice::voice_start,
            voice::voice_stop,
            voice::voice_cancel,
            voice::voice_open_privacy_settings,
            ipc::device_probe,
            ipc::device_capture,
            ipc::device_awake_status,
            ipc::device_set_awake,
            ipc::device_screenshot_bytes,
            ipc::device_copy_screenshot,
            ipc::device_save_screenshot,
            ipc::set_window_title,
            ipc::backend_state,
            ipc::retry_backend,
            deveco_desktop::git::git_state,
            deveco_desktop::git::git_commit,
            deveco_desktop::git::git_push,
            menubar::sync_tray_context,
            windrag::window_outer_position,
            windrag::move_window_by_pointer
        ])
        .setup(|app| {
            build_menu(app.handle())?;
            menubar::build(app.handle())?;
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move { run_backend(handle).await });
            Ok(())
        })
        .on_menu_event(|app, event| {
            // 菜单动作交给前端执行（前端才掌握会话状态）
            const APP_MENU_ACTIONS: &[&str] = &[
                "new_session",
                "settings",
                "toggle_right",
                "shortcuts",
                "open_logs",
                "reload_ui",
                "check_updates",
            ];
            let id = event.id().0.as_str();
            if APP_MENU_ACTIONS.contains(&id) {
                let _ = app.emit("deveco://menu", id.to_string());
            }
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                confirm_quit(window.app_handle());
            } else if let tauri::WindowEvent::Focused(focused) = event {
                if *focused {
                    restore_ui_visibility(window.app_handle());
                }
                // 非常驻模式跟随窗口的真实可见状态：隐藏 / 最小化时显示入口，
                // 重新出现在前台后收起。仅失焦但窗口仍可见时不应误显示。
                menubar::sync_tray_visibility(window.app_handle());
            }
        })
        .build(tauri::generate_context!())
        .expect("Tauri 构建失败");

    app.run(|handle, event| {
        if let tauri::RunEvent::ExitRequested { api, code, .. } = &event {
            if *code != Some(tauri::RESTART_EXIT_CODE)
                && !QUIT_APPROVED.swap(false, std::sync::atomic::Ordering::SeqCst)
            {
                api.prevent_exit();
                confirm_quit(handle);
            }
        }
        // 应用退出（含 Cmd+Q / AppleScript quit）时兜底回收 serve 进程组，
        // 这类退出路径不会走到 Rust 的 Drop。
        if let tauri::RunEvent::Exit = event {
            SHUTTING_DOWN.store(true, std::sync::atomic::Ordering::SeqCst);
            handle.state::<ipc::DeviceAwakeState>().shutdown_blocking();
            handle.state::<terminal::TerminalManager>().shutdown_all();
            handle.state::<voice::VoiceState>().cancel();
            shutdown_server(handle);
        }
    });
}

static QUIT_DIALOG_OPEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static QUIT_APPROVED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn confirm_quit(app: &AppHandle) {
    use std::sync::atomic::Ordering;
    if QUIT_DIALOG_OPEN.swap(true, Ordering::SeqCst) {
        return;
    }
    let handle = app.clone();
    app.dialog()
        .message("确定退出 DevEco Code 吗？退出后本地服务也会停止。")
        .title("退出 DevEco Code")
        .buttons(MessageDialogButtons::OkCancelCustom(
            "退出".into(),
            "取消".into(),
        ))
        .show(move |confirmed| {
            QUIT_DIALOG_OPEN.store(false, Ordering::SeqCst);
            if confirmed {
                QUIT_APPROVED.store(true, Ordering::SeqCst);
                handle.exit(0);
            }
        });
}

/// 后端主循环：自愈 + 事件流。
///
/// 状态机：Starting →（ensure）Ready →（流断开）Reconnecting →（健康检查失败）
/// Recovering →（重建成功）Ready /（失败）Failed →（退避或用户重试）Recovering …
///
/// 关键点：`Supervisor` 一直持有后端，重建时先停旧进程再拉起新进程；
/// 连接信息（base_url / auth）重建后重新写回 IPC 状态，前端无需感知端口变化。
/// 退出闸门：RunEvent::Exit 时置位，监管循环看到后立刻停手。
///
/// 没有这个闸门，退出流程杀掉 serve 后，监管循环会把「事件流中断」当成崩溃，
/// 在进程退出前又拉起一个新的 serve——留下孤儿进程并占住 CLI 的数据锁。
static SHUTTING_DOWN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn shutting_down() -> bool {
    SHUTTING_DOWN.load(std::sync::atomic::Ordering::SeqCst)
}

async fn run_backend(app: AppHandle) {
    let config_path = Config::default_path();
    let mut loaded = match &config_path {
        Some(path) => Config::load(path),
        None => Config::default(),
    };
    // 前端可能在 CLI 就绪前读取设置；先把磁盘配置放进共享状态，避免拿到默认值。
    {
        let settings = app.state::<ipc::SettingsState>();
        if let Ok(mut current) = settings.config.lock() {
            *current = loaded.clone();
        };
        if let Ok(mut current) = settings.config_path.lock() {
            *current = config_path.clone();
        };
    }
    if let (Ok(resource_dir), Some(data_dir)) = (app.path().resource_dir(), ipc::data_dir()) {
        emit_status(
            &app,
            "正在准备应用内置 CLI…".to_string(),
            Some("首次启动会复制 CLI 运行资源，之后直接复用。".to_string()),
            false,
        );
        match tauri::async_runtime::spawn_blocking(move || {
            bundled_cli::prepare(&resource_dir, &data_dir)
        })
        .await
        {
            Ok(Ok(Some(cli))) => {
                log::info!("启用内置 CLI：{}（{}）", cli.binary.display(), cli.version);
                loaded.bundled_cli = Some(cli);
            }
            Ok(Ok(None)) => {
                log::info!("未发现内置 CLI 资源，使用系统 CLI");
            }
            Ok(Err(err)) => {
                log::error!("准备内置 CLI 失败，回退系统 CLI：{err:#}");
                emit_status(
                    &app,
                    "内置 CLI 准备失败，将尝试系统 CLI".to_string(),
                    Some(format!("{err:#}")),
                    true,
                );
            }
            Err(err) => {
                log::error!("内置 CLI 准备任务失败，回退系统 CLI：{err}");
            }
        }
    }
    let ctl = app.state::<ipc::BackendCtl>().clone();
    let mut supervisor = Supervisor::new(loaded.clone());
    let mut attempt: u32 = 0;
    let mut ready_once = false;

    publish_phase(&app, Phase::Starting);

    loop {
        if shutting_down() {
            log::info!("应用正在退出，停止后端监管");
            supervisor.shutdown().await;
            return;
        }
        if let Err(reason) = supervisor.ensure().await {
            attempt = attempt.saturating_add(1);
            publish_phase(&app, Phase::Failed { reason, attempt });
            let wait = supervise::backoff(attempt);
            log::warn!("{}s 后重试重建后端（第 {attempt} 次）", wait.as_secs());
            tokio::select! {
                _ = tokio::time::sleep(wait) => {}
                _ = ctl.retry.notified() => log::info!("用户要求立即重试后端"),
                _ = ctl.restart.notified() => log::info!("用户要求重启本地服务"),
            }
            continue;
        }

        apply_backend(&app, &supervisor, config_path.as_ref(), &mut ready_once);

        let Some(url) = supervisor.global_event_url() else {
            attempt = attempt.saturating_add(1);
            publish_phase(
                &app,
                Phase::Failed {
                    reason: "后端未提供事件流地址".into(),
                    attempt,
                },
            );
            continue;
        };
        let auth = supervisor.auth();
        let project = supervisor.project_label();
        let base = supervisor.base_url().unwrap_or_default().to_string();

        let outcome = stream_until_down(
            &app,
            &url,
            auth.as_deref(),
            &project,
            &base,
            &mut supervisor,
            &ctl,
        )
        .await;

        if matches!(outcome, StreamOutcome::Restart) {
            log::info!("用户要求重启本地服务，回收当前进程组");
            supervisor.shutdown().await;
            if shutting_down() {
                return;
            }
            publish_phase(&app, Phase::Recovering { attempt: 1 });
            attempt = 1;
            continue;
        }

        if shutting_down() {
            log::info!("应用正在退出，跳过重建");
            supervisor.shutdown().await;
            return;
        }
        // 走到这里说明事件流断开且健康检查失败：交给下一轮 ensure 重建
        log::warn!("后端不可用，进入重建流程");
        publish_phase(&app, Phase::Recovering { attempt: 1 });
        attempt = 1;
    }
}

/// 后端就绪后同步连接信息、运行信息，并广播 `ready`。
fn apply_backend(
    app: &AppHandle,
    supervisor: &Supervisor,
    config_path: Option<&std::path::PathBuf>,
    ready_once: &mut bool,
) {
    let Some(backend) = supervisor.backend() else {
        return;
    };

    if let Some(pgid) = backend.server.pgid() {
        app.state::<ServerGroup>().set(Some(pgid));
        SERVER_PGID.store(pgid, std::sync::atomic::Ordering::SeqCst);
    }

    // 前端所有请求走 IPC 代理：重建后把新的 base_url 写回去即可继续工作
    app.state::<ipc::ServerConn>()
        .set(backend.server.base_url.clone(), backend.auth.clone());

    {
        let settings = app.state::<ipc::SettingsState>().clone();
        if let Ok(mut runtime) = settings.runtime.lock() {
            runtime.app_version = env!("CARGO_PKG_VERSION").to_string();
            runtime.base_url = Some(backend.server.base_url.clone());
            runtime.cli_path = Some(backend.cli.path.to_string_lossy().to_string());
            runtime.cli_version = backend.cli.version.map(|version| version.to_string());
            runtime.cli_env = backend.cli_env.clone();
            runtime.config_path = config_path.map(|path| path.to_string_lossy().to_string());
            runtime.log_dir = ipc::logs_dir().map(|path| path.to_string_lossy().to_string());
            runtime.data_dir = ipc::data_dir().map(|path| path.to_string_lossy().to_string());
        };
    }

    publish_phase(app, Phase::Ready);
    emit_status(app, "就绪".to_string(), None, false);

    if !*ready_once {
        *ready_once = true;
        log::info!(
            "后端就绪：{} · CLI {}",
            backend.server.base_url,
            backend.cli.path.display()
        );
        // 排查用：启动后立刻投递一条系统通知，验证通知权限与通道
        if std::env::var_os("DEVECO_DESKTOP_NOTIFY_TEST").is_some() {
            send_test_notification(app);
        }
    }
}

fn publish_phase(app: &AppHandle, phase: Phase) {
    let payload = phase.payload();
    if let Some(ctl) = app.try_state::<ipc::BackendCtl>() {
        ctl.set_phase(payload.clone());
    }
    menubar::set_phase(app, phase.clone());
    if let Err(err) = app.emit("deveco://backend", payload) {
        log::warn!("广播后端状态失败：{err}");
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StreamOutcome {
    Down,
    Restart,
}

/// 订阅事件流，直到确认后端已不可用（能自愈的断线在这里退避重连，不回到外层）。
async fn stream_until_down(
    app: &AppHandle,
    url: &str,
    auth: Option<&str>,
    project: &str,
    base: &str,
    supervisor: &mut Supervisor,
    ctl: &ipc::BackendCtl,
) -> StreamOutcome {
    let mut debouncer = Debouncer::new(DEBOUNCE_WINDOW);
    let mut attempts: u32 = 0;

    loop {
        let started = Instant::now();
        let inner_app = app.clone();
        let inner_project = project.to_string();
        let (relay_buffer, relay_task) = spawn_sse_forwarder(app.clone());
        let callback_buffer = Arc::clone(&relay_buffer);
        let result = tokio::select! {
            result = sse::stream_once(url, auth, |event| {
                handle_event(
                    &inner_app,
                    &inner_project,
                    &mut debouncer,
                    &event,
                    &callback_buffer,
                );
            }) => result,
            _ = ctl.restart.notified() => {
                log::info!("用户要求重启本地服务，结束当前事件流");
                stop_sse_forwarder(app, relay_buffer, relay_task).await;
                return StreamOutcome::Restart;
            }
        };
        stop_sse_forwarder(app, relay_buffer, relay_task).await;

        // 连接活得够久说明刚才只是短暂抖动，重新计数，避免退避越拖越长
        if started.elapsed() > Duration::from_secs(30) {
            attempts = 0;
        }
        attempts = attempts.saturating_add(1);
        match result {
            Ok(()) => log::warn!("事件流已关闭（第 {attempts} 次），准备重连"),
            Err(err) => log::warn!("事件流中断（第 {attempts} 次）：{err}"),
        }

        publish_phase(app, Phase::Reconnecting { attempts });
        let _ = app.emit("deveco://reconnecting", attempts);

        // 先判断进程是否还活着。macOS 文件夹授权弹窗未处理时，serve 会阻塞在
        // 文件访问上，健康检查也会失败；此时杀进程会打断授权并导致弹窗反复出现。
        // 只有确认进程已经退出时才交给监管者重建。
        if supervisor.liveness() == server::Liveness::Exited {
            log::warn!("serve 进程已退出，交给监管者重建：{base}");
            return StreamOutcome::Down;
        }
        if !server::health(base, auth).await {
            match supervisor.liveness() {
                server::Liveness::Exited => {
                    log::warn!("健康检查未通过且 serve 已退出，交给监管者重建：{base}");
                    return StreamOutcome::Down;
                }
                server::Liveness::Running => {
                    log::warn!(
                        "健康检查未通过，但 serve 进程仍在运行；保持进程并继续重连（可能正在等待系统授权）：{base}"
                    );
                }
                server::Liveness::Unowned => {
                    log::warn!("复用实例健康检查未通过，交给监管者重新接管：{base}");
                    return StreamOutcome::Down;
                }
            }
        }
        // 用户点「重启服务」时不再等下一轮退避：回到外层由 Supervisor 回收重建。
        tokio::select! {
            _ = tokio::time::sleep(supervise::backoff(attempts)) => {}
            _ = ctl.retry.notified() => {
                log::info!("用户要求立即重启后端，结束当前重连循环");
                return StreamOutcome::Down;
            }
            _ = ctl.restart.notified() => {
                log::info!("用户要求重启本地服务，结束当前重连循环");
                return StreamOutcome::Restart;
            }
        }
    }
}

/// 把 SSE 高频增量合并成低频 IPC；轮询窗口可见性，隐藏时只保留控制事件。
fn spawn_sse_forwarder(
    app: AppHandle,
) -> (
    Arc<Mutex<SseBatchBuffer>>,
    tauri::async_runtime::JoinHandle<()>,
) {
    let buffer = Arc::new(Mutex::new(SseBatchBuffer::default()));
    let sink = Arc::clone(&buffer);
    let task = tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(SSE_BATCH_INTERVAL);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            flush_sse_buffer(&app, &sink, main_window_visible(&app));
        }
    });
    (buffer, task)
}

fn flush_sse_buffer(app: &AppHandle, sink: &Arc<Mutex<SseBatchBuffer>>, visible: bool) {
    let batch = {
        let Ok(mut buffer) = sink.lock() else {
            log::warn!("SSE 转发缓冲锁中毒，停止当前批次");
            return;
        };
        buffer.drain(visible)
    };
    if batch.resync && app.emit("deveco://sse-resync", true).is_err() {
        mark_sse_resync(sink);
    }
    if !batch.events.is_empty() {
        if let Err(err) = app.emit("deveco://sse-batch", batch.events) {
            log::warn!("SSE 批量转发失败：{err}");
            mark_sse_resync(sink);
        }
    }
}

fn mark_sse_resync(sink: &Arc<Mutex<SseBatchBuffer>>) {
    if let Ok(mut buffer) = sink.lock() {
        buffer.request_resync();
    }
}

async fn stop_sse_forwarder(
    app: &AppHandle,
    buffer: Arc<Mutex<SseBatchBuffer>>,
    task: tauri::async_runtime::JoinHandle<()>,
) {
    // 先停止生产/转发任务并等它退出，再做最终 drain；否则旧任务可能在最终批次
    // 之后又发出自己的批次，造成顺序倒置。
    task.abort();
    let _ = task.await;

    // 流断开前最后不到一个时间窗的事件也要派发，尤其是 session.idle 和授权请求。
    flush_sse_buffer(app, &buffer, main_window_visible(app));
    while buffer
        .lock()
        .map(|buffer| buffer.has_pending())
        .unwrap_or(false)
    {
        flush_sse_buffer(app, &buffer, main_window_visible(app));
    }
    if buffer
        .lock()
        .map(|buffer| buffer.needs_resync())
        .unwrap_or(false)
    {
        let _ = app.emit("deveco://sse-resync", true);
    }
}

/// 只判断“窗口是否被隐藏或最小化”，不能用焦点判断：Cmd+Tab 后窗口仍可见，
/// 双屏或分屏用户应继续看到实时内容。
fn main_window_visible(app: &AppHandle) -> bool {
    let ui_visible = app
        .try_state::<UiVisibility>()
        .map(|state| state.visible())
        .unwrap_or(true);
    app.get_webview_window("main")
        .map(|window| {
            ui_visible
                && window.is_visible().unwrap_or(true)
                && !window.is_minimized().unwrap_or(false)
        })
        .unwrap_or(ui_visible)
}

fn handle_event(
    app: &AppHandle,
    project: &str,
    debouncer: &mut Debouncer,
    event: &SseEvent,
    relay_buffer: &Arc<Mutex<SseBatchBuffer>>,
) {
    // 每次事件读一遍配置：设置页改通知开关后立即生效，无需重启
    let policy = app
        .state::<ipc::SettingsState>()
        .config
        .lock()
        .map(|config| config.notifications.clone())
        .unwrap_or_default();
    // 全局事件流把每个事件包在 { directory, project, payload } 里，
    // 前端与通知逻辑只关心 payload；directory 用来给通知补项目名。
    let (directory, payload) = deveco_desktop::events::unwrap_global(&event.data);

    static RECEIVED: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let seq = RECEIVED.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    match relay_buffer.lock() {
        Ok(mut buffer) => buffer.push(payload.clone()),
        Err(_) => log::warn!("SSE 转发缓冲锁中毒，丢弃事件 #{seq}"),
    }
    if seq % 500 == 0 {
        log::info!("SSE 已接收 #{seq}");
    }

    let scoped = SseEvent {
        event: event.event.clone(),
        id: event.id.clone(),
        data: payload,
    };
    let notice = classify(&scoped);
    menubar::observe_notice(app, &notice);
    match notice {
        Notice::Ignored => return,
        Notice::Connected => {
            log::info!("事件流已连接");
            let _ = app.emit("deveco://connected", true);
            // 断线重连成功后必须把状态从 reconnecting 拉回 ready：
            // 否则界面会一直停在「正在重连」的提示条上。
            publish_phase(app, Phase::Ready);
            return;
        }
        _ => {}
    }

    let focused = app
        .get_webview_window("main")
        .and_then(|window| window.is_focused().ok())
        .unwrap_or(false);
    if !should_notify(&policy, &notice, focused) {
        return;
    }
    let Some(key) = Debouncer::key(&notice) else {
        return;
    };
    if !debouncer.allow(&key, Instant::now()) {
        return;
    }
    // 优先用事件自带的目录名，通知里显示真实的项目
    let label = directory
        .as_deref()
        .and_then(|dir| std::path::Path::new(dir).file_name())
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| project.to_string());
    let Some(text) = render(&notice, &label) else {
        return;
    };

    match app
        .notification()
        .builder()
        .title(&text.title)
        .body(&text.body)
        .show()
    {
        Ok(()) => log::info!("已发送通知：{}", text.title),
        Err(err) => log::warn!("通知发送失败：{err}"),
    }
}

fn emit_status(app: &AppHandle, message: String, detail: Option<String>, error: bool) {
    let _ = app.emit(
        "deveco://status",
        StatusPayload {
            message,
            detail,
            error,
        },
    );
}

fn focus_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    restore_ui_visibility(app);
    menubar::sync_tray_visibility(app);
}

/// WebView 的 Page Visibility 作为原生窗口状态的补充，覆盖 Cmd+H 等
/// `is_visible()` 未必立即变化的路径。
struct UiVisibility(std::sync::atomic::AtomicBool);

impl Default for UiVisibility {
    fn default() -> Self {
        Self(std::sync::atomic::AtomicBool::new(true))
    }
}

impl UiVisibility {
    fn visible(&self) -> bool {
        self.0.load(std::sync::atomic::Ordering::Relaxed)
    }

    fn set(&self, visible: bool) {
        self.0.store(visible, std::sync::atomic::Ordering::Relaxed);
    }

    /// 原生窗口已经回到前台时，无论 WebView 回报是否丢失都恢复转发。
    fn restore(&self) {
        self.0.store(true, std::sync::atomic::Ordering::Relaxed);
    }
}

#[tauri::command]
fn set_ui_visibility(visible: bool, state: tauri::State<'_, UiVisibility>) {
    state.set(visible);
}

fn restore_ui_visibility(app: &AppHandle) {
    if let Some(state) = app.try_state::<UiVisibility>() {
        state.restore();
    }
}

/// 日志同时写入 `~/Library/Logs/DevEco Code Desktop/app.log`。
/// GUI 从 Finder 启动时看不到 stderr，出问题只能靠这个文件定位。
fn init_logging() {
    let mut builder =
        env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info"));
    if let Some(dir) = log_dir() {
        if std::fs::create_dir_all(&dir).is_ok() {
            let path = dir.join("app.log");
            if let Ok(file) = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&path)
            {
                builder.target(env_logger::Target::Pipe(Box::new(SharedWriter::new(file))));
            }
        }
    }
    builder.init();
}

fn log_dir() -> Option<std::path::PathBuf> {
    dirs::home_dir().map(|home| home.join("Library/Logs/DevEco Code Desktop"))
}

/// 多个线程共享同一个日志文件句柄
struct SharedWriter(std::sync::Arc<std::sync::Mutex<std::fs::File>>);

impl SharedWriter {
    fn new(file: std::fs::File) -> Self {
        Self(std::sync::Arc::new(std::sync::Mutex::new(file)))
    }
}

impl std::io::Write for SharedWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        match self.0.lock() {
            Ok(mut file) => file.write(buf),
            Err(_) => Ok(buf.len()),
        }
    }

    fn flush(&mut self) -> std::io::Result<()> {
        match self.0.lock() {
            Ok(mut file) => file.flush(),
            Err(_) => Ok(()),
        }
    }
}

fn send_test_notification(app: &AppHandle) {
    match app
        .notification()
        .builder()
        .title("DevEco Code Desktop")
        .body("通知通道自检：桌面端已就绪")
        .show()
    {
        Ok(()) => log::info!("通知通道自检：已投递"),
        Err(err) => log::warn!("通知通道自检失败：{err}"),
    }
}

/// 记录 serve 子进程的进程组 id，供退出时兜底回收。
#[derive(Clone, Default)]
struct ServerGroup(std::sync::Arc<std::sync::atomic::AtomicI32>);

impl ServerGroup {
    fn set(&self, pgid: Option<i32>) {
        if let Some(pid) = pgid {
            self.0.store(pid, std::sync::atomic::Ordering::SeqCst);
        }
    }

    fn take(&self) -> Option<i32> {
        let pid = self.0.swap(0, std::sync::atomic::Ordering::SeqCst);
        (pid > 0).then_some(pid)
    }
}

fn shutdown_server(app: &AppHandle) {
    let group = app.state::<ServerGroup>();
    let Some(pgid) = group.take() else {
        // 启动阶段（健康检查中）还没有发布 pgid，用 lib 侧登记的兜底
        server::kill_active_group();
        return;
    };
    // 给监管循环一个调度窗口，避免它在回收之后又拉起新实例
    std::thread::sleep(Duration::from_millis(50));
    log::info!("退出：回收 serve 进程组 {pgid}");
    unsafe {
        libc::kill(-pgid, libc::SIGTERM);
    }
    std::thread::sleep(Duration::from_millis(600));
    unsafe {
        libc::kill(-pgid, libc::SIGKILL);
    }
}

/// serve 子进程组 id，供信号处理函数读取。
static SERVER_PGID: std::sync::atomic::AtomicI32 = std::sync::atomic::AtomicI32::new(0);

/// 被 kill / 系统注销时也要带走 serve：这条路径不走 Rust 的 Drop 与 RunEvent。
extern "C" fn handle_termination(_signal: libc::c_int) {
    let pgid = SERVER_PGID.load(std::sync::atomic::Ordering::SeqCst);
    if pgid > 0 {
        unsafe {
            libc::kill(-pgid, libc::SIGKILL);
        }
    }
    // 启动窗口期（pgid 尚未发布）也要带走 serve，否则会留下孤儿占端口
    server::kill_active_group();
    unsafe { libc::_exit(0) };
}

fn install_signal_handlers() {
    unsafe {
        libc::signal(
            libc::SIGTERM,
            handle_termination as *const () as libc::sighandler_t,
        );
        libc::signal(
            libc::SIGINT,
            handle_termination as *const () as libc::sighandler_t,
        );
        libc::signal(
            libc::SIGHUP,
            handle_termination as *const () as libc::sighandler_t,
        );
    }
}

/// 原生菜单：把常用动作挂到 macOS 菜单栏与快捷键上
fn build_menu(app: &AppHandle) -> tauri::Result<()> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};

    let app_menu = SubmenuBuilder::new(app, "DevEco Code")
        .item(&PredefinedMenuItem::about(app, None, None)?)
        .item(&MenuItemBuilder::with_id("check_updates", "检查更新…").build(app)?)
        .separator()
        .item(
            &MenuItemBuilder::with_id("settings", "设置…")
                .accelerator("CmdOrCtrl+,")
                .build(app)?,
        )
        .separator()
        .item(&PredefinedMenuItem::hide(app, None)?)
        .item(&PredefinedMenuItem::hide_others(app, None)?)
        .separator()
        .item(&PredefinedMenuItem::quit(app, None)?)
        .build()?;

    let file_menu = SubmenuBuilder::new(app, "文件")
        .item(
            &MenuItemBuilder::with_id("new_session", "新建会话")
                .accelerator("CmdOrCtrl+N")
                .build(app)?,
        )
        .separator()
        .item(&PredefinedMenuItem::close_window(app, None)?)
        .build()?;

    let edit_menu = SubmenuBuilder::new(app, "编辑")
        .item(&PredefinedMenuItem::undo(app, None)?)
        .item(&PredefinedMenuItem::redo(app, None)?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, None)?)
        .item(&PredefinedMenuItem::copy(app, None)?)
        .item(&PredefinedMenuItem::paste(app, None)?)
        .item(&PredefinedMenuItem::select_all(app, None)?)
        .build()?;

    let view_menu = SubmenuBuilder::new(app, "视图")
        .item(
            &MenuItemBuilder::with_id("toggle_right", "切换右侧面板")
                .accelerator("CmdOrCtrl+Shift+B")
                .build(app)?,
        )
        .separator()
        .item(
            &MenuItemBuilder::with_id("shortcuts", "快捷键")
                .accelerator("CmdOrCtrl+/")
                .build(app)?,
        )
        .item(&MenuItemBuilder::with_id("open_logs", "打开日志目录").build(app)?)
        .item(
            &MenuItemBuilder::with_id("reload_ui", "重新加载界面")
                .accelerator("CmdOrCtrl+R")
                .build(app)?,
        )
        .build()?;

    let window_menu = SubmenuBuilder::new(app, "窗口")
        .item(&PredefinedMenuItem::minimize(app, None)?)
        .item(&PredefinedMenuItem::maximize(app, None)?)
        .build()?;

    let menu = MenuBuilder::new(app)
        .items(&[&app_menu, &file_menu, &edit_menu, &view_menu, &window_menu])
        .build()?;
    app.set_menu(menu)?;
    Ok(())
}
