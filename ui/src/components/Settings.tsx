import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../api";
import { emitAppEvent, onAppEvent } from "../appEvents";
import { useApp } from "../store";
import { configureAutoCheck } from "../update";
import type {
  AppConfig,
  CliConfigScope,
  CliConfigSources,
  CliConfigSummary,
  RuntimeInfo,
  SettingsPage,
  ShellInfo,
} from "../types";
import { Icon, type IconName } from "./Icon";
import AccountModelsPage from "./settings/AccountModelsPage";
import AgentPermissionsPage from "./settings/AgentPermissionsPage";
import AppearancePage from "./settings/AppearancePage";
import AboutPage from "./settings/AboutPage";
import CliServicePage from "./settings/CliServicePage";
import CliConfigPage from "./settings/CliConfigPage";
import ExtensionsPage from "./settings/ExtensionsPage";
import VoicePage from "./settings/VoicePage";
import { Row, Toggle } from "./settings/SettingsPrimitives";
import {
  useCliConfigEditor,
  type CliConfigEditor,
} from "./settings/useCliConfigEditor";

type Status =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved" }
  | { kind: "error"; message: string };

const PAGES: Array<{
  id: SettingsPage;
  label: string;
  hint: string;
  icon: IconName;
  group: string;
}> = [
  {
    id: "appearance",
    label: "通用",
    hint: "外观、字体、语音与通知",
    icon: "sliders",
    group: "基础",
  },
  {
    id: "account",
    label: "账号与模型",
    hint: "账号、配额、默认模型与 Provider",
    icon: "account",
    group: "工作",
  },
  {
    id: "agent",
    label: "Agent 与扩展",
    hint: "Agent 权限、命令与扩展",
    icon: "branch",
    group: "工作",
  },
  {
    id: "cli",
    label: "CLI 与服务",
    hint: "CLI 路径、服务与诊断",
    icon: "terminal",
    group: "高级",
  },
  {
    id: "about",
    label: "关于与诊断",
    hint: "版本、更新与运行状态",
    icon: "activity",
    group: "高级",
  },
];

const CONFIG_PAGES = new Set<SettingsPage>(["account", "agent", "cli"]);
const ALIASES: Partial<Record<SettingsPage, SettingsPage>> = {
  voice: "appearance",
  appearance: "appearance",
  extensions: "agent",
  agent: "agent",
  notifications: "appearance",
  diagnostics: "about",
  about: "about",
};

export default function Settings() {
  const close = useApp((s) => s.closeSettings);
  const requestedPage = useApp((s) => s.settingsPage);
  const activePage = ALIASES[requestedPage] ?? requestedPage;
  const setActivePage = useApp((s) => s.setSettingsPage);
  const directory = useApp((s) => s.directory);
  const agents = useApp((s) => s.agents);
  const selectedAgent = useApp((s) => s.selectedAgent);
  const loadMeta = useApp((s) => s.loadMeta);
  const loadModels = useApp((s) => s.loadModels);
  const backendState = useApp((s) => s.backend.state);
  const streaming = useApp((s) => s.streaming);
  const [draft, setDraft] = useState<AppConfig | null>(null);
  const [original, setOriginal] = useState<AppConfig | null>(null);
  const [runtime, setRuntime] = useState<RuntimeInfo | null>(null);
  const [cliConfig, setCliConfig] = useState<CliConfigSummary | null>(null);
  const [sources, setSources] = useState<CliConfigSources | null>(null);
  const [shells, setShells] = useState<ShellInfo[]>([]);
  const [cliScope, setCliScope] = useState<CliConfigScope>("global");
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [restartRequired, setRestartRequired] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [upgradeTarget, setUpgradeTarget] = useState("");
  const [upgrading, setUpgrading] = useState(false);
  const [upgradeResult, setUpgradeResult] = useState<string | null>(null);
  const saveFromMenu = useRef<() => void>(() => undefined);
  const pageRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const isConfigPage = CONFIG_PAGES.has(activePage);
  const cliEditor = useCliConfigEditor({
    backendState,
    directory,
    scope: cliScope,
    enabled: isConfigPage,
    streaming,
  });

  useEffect(() => {
    void api
      .getSettings()
      .then(({ config, runtime }) => {
        setDraft(config);
        setOriginal(config);
        setRuntime(runtime);
      })
      .catch((err) => setStatus({ kind: "error", message: String(err) }));
  }, []);

  useEffect(() => {
    if (backendState !== "ready") return;
    let cancelled = false;
    void api
      .cliConfig(directory ?? undefined)
      .then((config) => {
        if (!cancelled) setCliConfig(config);
      })
      .catch(() => {
        if (!cancelled) setCliConfig(null);
      });
    return () => {
      cancelled = true;
    };
  }, [backendState, directory]);

  useEffect(() => {
    if (backendState !== "ready" || !isConfigPage) return;
    let cancelled = false;
    void api
      .cliConfigSources(directory)
      .then((next) => {
        if (!cancelled) setSources(next);
      })
      .catch(() => {
        if (!cancelled) setSources(null);
      });
    void api
      .shells(directory ?? undefined)
      .then((next) => {
        if (!cancelled) setShells(next);
      })
      .catch(() => {
        if (!cancelled) setShells([]);
      });
    return () => {
      cancelled = true;
    };
  }, [backendState, directory, isConfigPage]);

  useEffect(
    () => onAppEvent("settings-save", () => saveFromMenu.current()),
    [],
  );

  // 面板要等配置加载完才渲染，所以依赖 draft；否则焦点会留在背后的主界面
  useEffect(() => {
    if (draft) panelRef.current?.focus();
  }, [draft]);

  // 切换分类时从详情顶部开始，避免沿用上一页的滚动位置
  useEffect(() => {
    pageRef.current?.scrollTo({ top: 0 });
    cliEditor.clearNotice();
  }, [activePage, cliEditor.clearNotice]);

  // Esc 关闭、⌘S 保存、Tab 在面板内循环
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        // 子弹层自行处理 Esc；这里不能再关闭整个设置面板。
        if (document.querySelector(".settings-submodal")) return;
        requestClose();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        saveFromMenu.current();
        return;
      }
      if (event.key !== "Tab" || !panelRef.current) return;
      const focusable = panelRef.current.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!draft) {
    return (
      <div className="settings-overlay" onClick={close}>
        <div
          className="settings-panel"
          role="dialog"
          aria-modal="true"
          aria-label="设置"
          onClick={(event) => event.stopPropagation()}
        >
          <div className="settings-empty">正在读取设置…</div>
        </div>
      </div>
    );
  }

  const dirty = JSON.stringify(draft) !== JSON.stringify(original);
  const page = PAGES.find((item) => item.id === activePage) ?? PAGES[0];
  const notify = draft.notifications;
  const showSave = activePage === "appearance" || dirty;
  const cliSaveLabel =
    activePage === "account"
      ? "保存模型设置"
      : activePage === "agent"
        ? "保存 Agent 设置"
        : "保存 CLI 配置";

  const patchNotifications = (patch: Partial<AppConfig["notifications"]>) =>
    setDraft({ ...draft, notifications: { ...notify, ...patch } });
  const patchServer = (patch: Partial<AppConfig["server"]>) =>
    setDraft({ ...draft, server: { ...draft.server, ...patch } });
  const patchBundledCli = (use_bundled_cli: boolean) =>
    setDraft({ ...draft, use_bundled_cli });
  const patchMenuBar = (patch: Partial<AppConfig["menu_bar"]>) =>
    setDraft({ ...draft, menu_bar: { ...draft.menu_bar, ...patch } });
  const patchVoice = (patch: Partial<AppConfig["voice"]>) =>
    setDraft({ ...draft, voice: { ...draft.voice, ...patch } });

  const save = async () => {
    setStatus({ kind: "saving" });
    try {
      const result = await api.saveSettings(draft);
      setOriginal(result.config);
      setDraft(result.config);
      setRestartRequired(result.restartRequired);
      configureAutoCheck(result.config.updates.auto_check);
      emitAppEvent("settings-saved", result.config);
      setStatus({ kind: "saved" });
    } catch (err) {
      setStatus({ kind: "error", message: String(err) });
    }
  };

  const detect = async () => {
    setDetecting(true);
    setStatus({ kind: "idle" });
    try {
      const found = await api.probeCli(null);
      setDraft((current) => (current ? { ...current, cli_path: found.path } : current));
    } catch (err) {
      setStatus({ kind: "error", message: String(err) });
    } finally {
      setDetecting(false);
    }
  };

  const requestClose = () => {
    if (cliEditor.dirty && !window.confirm("CLI 配置还有未保存修改，确定关闭设置？")) return;
    close();
  };

  const changeScope = (next: CliConfigScope) => {
    if (next === cliScope) return;
    if (cliEditor.dirty && !window.confirm("切换配置范围会放弃当前未保存修改，继续？")) return;
    setCliScope(next);
  };

  const changePage = (next: SettingsPage) => {
    const target = ALIASES[next] ?? next;
    if (target === activePage) return;
    if (!CONFIG_PAGES.has(target) && cliEditor.dirty) {
      if (
        !window.confirm("CLI 配置还有未保存修改，切换分类会丢弃这些修改。继续？")
      ) {
        return;
      }
    }
    setActivePage(target);
  };

  const saveCli = async () => {
    const ok = await cliEditor.save();
    if (ok) {
      setStatus({ kind: "saved" });
      await refreshCliDerived();
    }
  };

  const refreshCliDerived = async () => {
    const [config, nextSources] = await Promise.all([
      api.cliConfig(directory ?? undefined).catch(() => null),
      api.cliConfigSources(directory).catch(() => null),
    ]);
    setCliConfig(config);
    setSources(nextSources);
    await Promise.allSettled([cliEditor.reload(), loadMeta(), loadModels(true)]);
  };

  const upgradeCli = async () => {
    if (upgrading) return;
    if (!window.confirm("升级会替换本机 CLI，正在运行的会话可能中断。继续？")) return;
    setUpgrading(true);
    setUpgradeResult(null);
    try {
      const result = await api.upgradeCli(upgradeTarget.trim() || undefined);
      setUpgradeResult(
        result.success
          ? `已升级到 ${result.version ?? "新版本"}，请重启应用加载新 CLI。`
          : `升级失败：${result.error ?? "未知错误"}`,
      );
    } catch (err) {
      setUpgradeResult(String(err));
    } finally {
      setUpgrading(false);
    }
  };

  saveFromMenu.current = () => {
    if (isConfigPage && cliEditor.dirty) {
      void saveCli();
      return;
    }
    if (dirty) void save();
  };

  const renderContent = (): ReactNode => {
    switch (activePage) {
      case "appearance":
        return (
          <>
            <AppearancePage
              menuBar={draft.menu_bar}
              onMenuBarChange={patchMenuBar}
            />
            <VoicePage
              draft={draft}
              notifications={notify}
              onVoiceChange={patchVoice}
              onNotificationsChange={patchNotifications}
            />
          </>
        );
      case "account":
        return (
          <AccountModelsPage
            directory={directory}
            config={cliConfig}
            editor={cliEditor}
            onRefreshConfig={refreshCliDerived}
          />
        );
      case "agent":
        return (
          <>
            <AgentPermissionsPage
              config={cliConfig}
              agents={agents}
              selectedAgent={selectedAgent}
              editor={cliEditor}
              directory={directory}
              onRefreshConfig={refreshCliDerived}
            />
            <ExtensionsPage
              directory={directory}
              config={cliConfig}
              editor={cliEditor}
              onRefreshConfig={refreshCliDerived}
            />
          </>
        );
      case "cli":
        return (
          <>
            <CliConfigPage
              editor={cliEditor}
              sources={sources}
              shells={shells}
              agents={agents}
              onOpenPath={(path) => void api.revealPath(path)}
            />
            <CliServicePage
              draft={draft}
              runtime={runtime}
              config={cliConfig}
              directory={directory}
              detecting={detecting}
              onCliPathChange={(cli_path) => setDraft({ ...draft, cli_path })}
              onBundledCliChange={patchBundledCli}
              onServerChange={patchServer}
              onDetect={() => void detect()}
            />
            <DiagnosticsSection
              runtime={runtime}
              backendState={backendState}
              upgradeTarget={upgradeTarget}
              upgrading={upgrading}
              upgradeResult={upgradeResult}
              onUpgradeTargetChange={setUpgradeTarget}
              onUpgrade={() => void upgradeCli()}
            />
          </>
        );
      case "about":
        return (
          <>
            <AboutPage
              runtime={runtime}
              autoCheck={draft.updates.auto_check}
              onAutoCheckChange={(auto_check) =>
                setDraft({ ...draft, updates: { ...draft.updates, auto_check } })
              }
            />
            <DiagnosticsSection
              runtime={runtime}
              backendState={backendState}
              upgradeTarget={upgradeTarget}
              upgrading={upgrading}
              upgradeResult={upgradeResult}
              onUpgradeTargetChange={setUpgradeTarget}
              onUpgrade={() => void upgradeCli()}
            />
          </>
        );
      default:
        return null;
    }
  };

  return (
    <div className="settings-overlay" onClick={requestClose}>
      <div
        className="settings-panel"
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="settings-head">
          <span id="settings-title">设置</span>
          <button
            className="settings-close"
            onClick={requestClose}
            title="关闭 (Esc)"
            aria-label="关闭"
          >
            <Icon name="close" size={16} />
          </button>
        </header>

        <div className="settings-layout">
          <nav className="settings-nav" aria-label="设置分类">
            {PAGES.reduce<ReactNode[]>((nodes, item, index) => {
              if (index === 0 || PAGES[index - 1].group !== item.group) {
                nodes.push(
                  <div className="settings-nav-label" key={`group-${item.group}`}>
                    {item.group}
                  </div>,
                );
              }
              nodes.push(
                <button
                  key={item.id}
                  className={`settings-nav-btn ${activePage === item.id ? "active" : ""}`}
                  onClick={() => changePage(item.id)}
                  aria-current={activePage === item.id ? "page" : undefined}
                >
                  <Icon name={item.icon} size={17} />
                  <span>{item.label}</span>
                </button>,
              );
              return nodes;
            }, [])}
          </nav>

          <div
            className="settings-body"
            ref={pageRef}
            role="region"
            aria-labelledby="settings-page-title"
          >
            <div className="settings-page">
              <header className="settings-page-head">
                <h2 id="settings-page-title">{page.label}</h2>
                <p>{page.hint}</p>
              </header>
              {isConfigPage && (
                <div className="settings-scope-bar">
                  <div className="settings-scope-copy">
                    <strong>
                      {cliScope === "project" ? "当前工作区配置" : "全局配置"}
                    </strong>
                    <small>
                      {cliScope === "project"
                        ? directory ?? "未选择工作区"
                        : sources?.global_path ?? "全局 deveco.jsonc"}
                    </small>
                  </div>
                  {cliEditor.dirty && (
                    <span className="settings-scope-dirty">未保存</span>
                  )}
                  <div className="seg">
                    <button
                      className={`seg-btn ${cliScope === "global" ? "on" : ""}`}
                      onClick={() => changeScope("global")}
                    >
                      全局
                    </button>
                    <button
                      className={`seg-btn ${cliScope === "project" ? "on" : ""}`}
                      onClick={() => changeScope("project")}
                      disabled={!directory}
                      title={directory ? undefined : "先选择一个工作区"}
                    >
                      当前工作区
                    </button>
                  </div>
                </div>
              )}
              {renderContent()}
            </div>
          </div>
        </div>

        <footer className="settings-foot">
          <span className="settings-status" role="status" aria-live="polite">
            {status.kind === "error" && <span className="err">{status.message}</span>}
            {cliEditor.error && <span className="err">{cliEditor.error}</span>}
            {cliEditor.notice && <span className="ok">{cliEditor.notice}</span>}
            {status.kind === "saved" && !restartRequired && (
              <span className="ok">已保存</span>
            )}
            {restartRequired && (
              <span className="warn">已保存，重启应用后生效</span>
            )}
          </span>
          <div className="settings-buttons">
            <button className="ghost-btn" onClick={requestClose}>
              关闭
            </button>
            {isConfigPage && cliEditor.dirty && (
              <button
                className="primary-btn"
                onClick={() => void saveCli()}
                disabled={
                  cliEditor.saving ||
                  cliEditor.parseErrors.length > 0
                }
              >
                {cliEditor.saving ? "保存中…" : cliSaveLabel}
              </button>
            )}
            {showSave && (
              <button
                className={`primary-btn ${isConfigPage && cliEditor.dirty ? "secondary" : ""}`}
                onClick={() => void save()}
                disabled={!dirty || status.kind === "saving"}
              >
                {status.kind === "saving"
                  ? "保存中…"
                  : isConfigPage
                    ? "保存桌面端设置"
                    : "保存"}
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}

function DiagnosticsSection({
  runtime,
  backendState,
  upgradeTarget,
  upgrading,
  upgradeResult,
  onUpgradeTargetChange,
  onUpgrade,
}: {
  runtime: RuntimeInfo | null;
  backendState: string;
  upgradeTarget: string;
  upgrading: boolean;
  upgradeResult: string | null;
  onUpgradeTargetChange: (value: string) => void;
  onUpgrade: () => void;
}) {
  return (
    <section>
      <h3>运行状态</h3>
      <Row label="CLI 路径" value={runtime?.cliPath ?? "未找到"} mono />
      <Row label="CLI 版本" value={runtime?.cliVersion ?? "未知"} />
      <Row label="服务地址" value={runtime?.baseUrl ?? "未就绪"} mono />
      <Row label="应用版本" value={runtime?.appVersion ?? "-"} />
      <Row label="后端状态" value={backendLabel(backendState)} />
      <div className="settings-actions">
        <button
          className="ghost-btn"
          onClick={() => runtime?.logDir && void api.openPath(runtime.logDir)}
        >
          打开日志目录
        </button>
        <button
          className="ghost-btn"
          onClick={() =>
            runtime?.configPath && void api.openPath(runtime.configPath)
          }
        >
          打开应用配置
        </button>
        <button className="ghost-btn danger" onClick={() => void api.restartApp()}>
          重启应用
        </button>
      </div>
      <p className="settings-note">
        升级完成后需要重启应用，新的 serve 进程才会使用新 CLI。
      </p>
      <div className="settings-inline-form">
        <input
          className="settings-input wide mono"
          value={upgradeTarget}
          placeholder="目标版本，留空升级到 latest"
          onChange={(event) => onUpgradeTargetChange(event.target.value)}
        />
        <button className="ghost-btn" onClick={onUpgrade} disabled={upgrading}>
          {upgrading ? "升级中…" : "升级 CLI"}
        </button>
      </div>
      {upgradeResult && <p className="settings-note">{upgradeResult}</p>}
    </section>
  );
}

function backendLabel(state: string): string {
  if (state === "ready") return "已连接";
  if (state === "starting") return "启动中";
  if (state === "reconnecting") return "重连中";
  if (state === "recovering") return "重建中";
  if (state === "failed") return "不可用";
  return state;
}
