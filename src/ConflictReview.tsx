import { useState } from "react";
import { X } from "lucide-react";
import { NotePreview } from "./Editor";
import { resolveConflict } from "./db";
import { confirmAction } from "./dialog";
import { useEditLock } from "./useEditLock";
import { emptyDoc, type LocalRecord } from "./types";
export function ConflictReview({
  copy,
  original,
  canEdit,
  onClose,
  onResolved,
  onError,
}: {
  copy: LocalRecord;
  original?: LocalRecord;
  canEdit: boolean;
  onClose: () => void;
  onResolved: (id: string) => void;
  onError: (s: string) => void;
}) {
  const [snapshot] = useState({ copy, original });
  const [busy, setBusy] = useState(false);
  const originalEditable = useEditLock(snapshot.original?.id || null);
  const changed =
    JSON.stringify(copy) !== JSON.stringify(snapshot.copy) ||
    JSON.stringify(original) !== JSON.stringify(snapshot.original);
  async function choose(keep: "original" | "copy") {
    const message =
      keep === "original"
        ? "保留原笔记，并将冲突副本移入回收站？"
        : snapshot.original?.deleted_at
          ? "原笔记已删除。恢复它并使用副本内容，同时将副本移入回收站？"
          : "用副本内容更新原笔记，并将副本移入回收站？";
    if (!(await confirmAction(message))) return;
    setBusy(true);
    try {
      const id = await resolveConflict(snapshot.copy, snapshot.original, keep);
      onResolved(id);
    } catch (e) {
      onError(e instanceof Error ? e.message : "处理冲突失败");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="modal-overlay">
      <section
        className="modal conflict-review"
        role="dialog"
        aria-modal="true"
        aria-label="比较冲突版本"
      >
        <header>
          <h2>比较冲突版本</h2>
          <button aria-label="关闭冲突比较" onClick={onClose}>
            <X />
          </button>
        </header>
        <p>
          两份内容均已保留。可以选择一个版本，或关闭比较后编辑副本，再回来确认。被替换的云端内容仍可通过历史版本找回。
        </p>
        <div className="conflict-columns">
          {[
            { name: "原笔记", record: snapshot.original },
            { name: "冲突副本", record: snapshot.copy },
          ].map(({ name, record }) => (
            <article key={name}>
              <h3>
                {name}
                {record?.deleted_at ? " · 已在回收站" : ""}
              </h3>
              {record ? (
                <>
                  <h4>{record.data.title || "未命名笔记"}</h4>
                  <time>
                    {new Date(record.updated_at).toLocaleString("zh-CN")}
                  </time>
                  <NotePreview
                    body={record.data.body || emptyDoc}
                    label={name + "正文"}
                  />
                </>
              ) : (
                <p>原笔记尚未同步到本机，请先联网同步。</p>
              )}
            </article>
          ))}
        </div>
        {changed && (
          <p role="alert">
            比较期间内容发生了变化，请关闭后重新打开比较，确认最新内容。
          </p>
        )}
        {!originalEditable && (
          <p>原笔记正在其他标签页编辑，关闭那里的笔记后可处理冲突。</p>
        )}
        <div className="conflict-actions">
          <button onClick={onClose}>继续编辑副本</button>
          <button
            disabled={
              busy ||
              changed ||
              !canEdit ||
              !originalEditable ||
              !snapshot.original
            }
            onClick={() => void choose("original")}
          >
            保留原笔记
          </button>
          <button
            className="primary"
            disabled={
              busy ||
              changed ||
              !canEdit ||
              !originalEditable ||
              !snapshot.original
            }
            onClick={() => void choose("copy")}
          >
            保留副本内容
          </button>
        </div>
      </section>
    </div>
  );
}
