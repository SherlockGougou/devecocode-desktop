import { useEffect, useMemo, useState } from "react";
import { modelKey } from "../../models";
import type { ModelInfo } from "../../types";
import { Icon } from "../Icon";
import type { ModelGroup } from "./accountModels";
import { EmptyState, Toggle } from "./SettingsPrimitives";

type Filter = "all" | "visible" | "hidden";

export default function ModelVisibilityDialog({
  groups,
  hiddenKeys,
  onToggle,
  onBulk,
  onClose,
}: {
  groups: ModelGroup[];
  hiddenKeys: ReadonlySet<string>;
  onToggle: (model: ModelInfo, visible: boolean) => void;
  onBulk: (models: ModelInfo[], visible: boolean) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const total = groups.reduce((sum, group) => sum + group.items.length, 0);
  const visible = groups.reduce(
    (sum, group) =>
      sum +
      group.items.filter(
        (model) => !hiddenKeys.has(modelKey(model.providerID, model.id)),
      ).length,
    0,
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return groups.flatMap((group) => {
      const items = group.items.filter((model) => {
        const key = modelKey(model.providerID, model.id);
        const hidden = hiddenKeys.has(key);
        if (filter === "visible" && hidden) return false;
        if (filter === "hidden" && !hidden) return false;
        if (!needle) return true;
        return [model.name, model.id, model.providerID, group.name]
          .filter(Boolean)
          .some((value) => String(value).toLocaleLowerCase().includes(needle));
      });
      return items.length > 0 ? [{ ...group, items }] : [];
    });
  }, [filter, groups, hiddenKeys, query]);

  const visibleFiltered = filtered.reduce(
    (sum, group) => sum + group.items.length,
    0,
  );

  return (
    <div
      className="settings-submodal-overlay"
      onClick={onClose}
      role="presentation"
    >
      <div
        className="settings-submodal settings-model-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="model-visibility-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="settings-submodal-head">
          <div>
            <h3 id="model-visibility-title">管理模型</h3>
            <p className="settings-modal-hint">
              选择显示在模型菜单和设置下拉里的模型；开关即时生效。
            </p>
          </div>
          <button className="settings-close" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </header>

        <div className="settings-model-toolbar">
          <input
            className="settings-input settings-model-search"
            autoFocus
            value={query}
            placeholder="搜索模型或 Provider"
            aria-label="搜索模型或 Provider"
            onChange={(event) => setQuery(event.target.value)}
          />
          <div className="seg" aria-label="筛选模型">
            {(
              [
                ["all", "全部"],
                ["visible", "已启用"],
                ["hidden", "未启用"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                className={`seg-btn ${filter === value ? "on" : ""}`}
                aria-pressed={filter === value}
                onClick={() => setFilter(value)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="settings-model-bulk">
          <span>
            已启用 {visible} / {total}
            {query.trim() || filter !== "all" ? ` · 当前显示 ${visibleFiltered}` : ""}
          </span>
          <div>
            <button
              className="ghost-btn small"
              onClick={() => onBulk(groups.flatMap((group) => group.items), true)}
            >
              全部启用
            </button>
            <button
              className="ghost-btn small"
              onClick={() => onBulk(groups.flatMap((group) => group.items), false)}
            >
              全部关闭
            </button>
          </div>
        </div>

        <div className="settings-model-scroll">
          {filtered.length === 0 ? (
            <EmptyState>没有匹配的模型。</EmptyState>
          ) : (
            filtered.map((group) => {
              const isCollapsed = Boolean(collapsed[group.providerID]);
              const groupVisible = group.items.filter(
                (model) =>
                  !hiddenKeys.has(modelKey(model.providerID, model.id)),
              ).length;
              return (
                <div className="settings-model-group" key={group.providerID}>
                  <div className="settings-model-group-head">
                    <button
                      className="settings-model-group-toggle"
                      aria-expanded={!isCollapsed}
                      onClick={() =>
                        setCollapsed((current) => ({
                          ...current,
                          [group.providerID]: !isCollapsed,
                        }))
                      }
                    >
                      <Icon
                        name={isCollapsed ? "chevron-right" : "chevron-down"}
                        size={12}
                      />
                      <span>{group.name}</span>
                      <small>
                        {groupVisible} / {group.items.length} 已启用
                      </small>
                    </button>
                    <div className="settings-model-group-actions">
                      <button
                        className="link-btn"
                        onClick={() => onBulk(group.items, true)}
                      >
                        全开
                      </button>
                      <button
                        className="link-btn"
                        onClick={() => onBulk(group.items, false)}
                      >
                        全关
                      </button>
                    </div>
                  </div>
                  {!isCollapsed &&
                    group.items.map((model) => {
                      const name = model.name ?? model.id;
                      const key = modelKey(model.providerID, model.id);
                      return (
                        <Toggle
                          key={key}
                          label={name}
                          hint={name === model.id ? model.providerID : model.id}
                          checked={!hiddenKeys.has(key)}
                          onChange={(next) => onToggle(model, next)}
                        />
                      );
                    })}
                </div>
              );
            })
          )}
        </div>

        <footer className="settings-submodal-foot">
          <span className="settings-modal-foot-note">
            只影响本桌面端的模型菜单，不改 CLI 配置。
          </span>
          <button className="primary-btn" onClick={onClose}>
            完成
          </button>
        </footer>
      </div>
    </div>
  );
}
