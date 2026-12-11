import { useEffect, useRef, useState } from "react";
import {
  EditorContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  useEditor,
  type NodeViewProps,
} from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Highlight from "@tiptap/extension-highlight";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { TableKit } from "@tiptap/extension-table";
import ImageExtension from "@tiptap/extension-image";
import Placeholder from "@tiptap/extension-placeholder";
import {
  Bold,
  Italic,
  Highlighter,
  List,
  ListOrdered,
  ListTodo,
  Quote,
  Code2,
  Table2,
  ImagePlus,
  Link2,
  Undo2,
  Redo2,
  Strikethrough,
  Minus,
} from "lucide-react";
import { imageBlob, importImage, saveBody } from "./db";
import { ask } from "./dialog";
import { ImeInput } from "./ImeInput";
import type { LocalRecord, DocNode } from "./types";
function ImageView({
  node,
  updateAttributes,
  selected,
  editor,
}: NodeViewProps) {
  const [src, setSrc] = useState(""),
    [error, setError] = useState(""),
    [retry, setRetry] = useState(0),
    [expanded, setExpanded] = useState(false);
  useEffect(() => {
    let active = true;
    let url = "";
    setError("");
    imageBlob(String(node.attrs.assetId))
      .then((b) => {
        url = URL.createObjectURL(b);
        if (active) setSrc(url);
      })
      .catch((e) => setError(e.message));
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [node.attrs.assetId, retry]);
  return (
    <NodeViewWrapper
      className={"note-image " + (selected ? "selected" : "")}
      contentEditable={false}
    >
      {src ? (
        <img
          src={src}
          loading="lazy"
          decoding="async"
          alt={node.attrs.alt || "笔记图片"}
          style={{ width: node.attrs.width || 640 }}
          onDoubleClick={() => {
            const w = window.open("", "_blank");
            if (w) {
              w.opener = null;
              const img = w.document.createElement("img");
              img.src = src;
              img.style.maxWidth = "100%";
              w.document.body.append(img);
            }
          }}
        />
      ) : (
        <div className="image-placeholder">
          {error || "加载图片…"}
          {error && (
            <button onClick={() => setRetry((x) => x + 1)}>重试加载图片</button>
          )}
        </div>
      )}
      {expanded && (
        <div
          className="lightbox"
          role="dialog"
          aria-label="图片预览"
          onClick={() => setExpanded(false)}
        >
          <button aria-label="关闭图片预览" onClick={() => setExpanded(false)}>
            关闭
          </button>
          <img src={src} alt={node.attrs.alt || "图片预览"} />
        </div>
      )}
      {selected && editor.isEditable && (
        <div className="image-controls">
          <button onClick={() => setExpanded(true)}>查看大图</button>
          <label>
            宽度{" "}
            <input
              type="range"
              min="100"
              max="1000"
              step="20"
              value={node.attrs.width || 640}
              onChange={(e) =>
                updateAttributes({ width: Number(e.target.value) })
              }
            />
          </label>
          <ImeInput
            aria-label="图片说明"
            placeholder="图片说明"
            value={node.attrs.alt || ""}
            onCommit={(alt) => updateAttributes({ alt })}
          />
        </div>
      )}
      {node.attrs.alt && <figcaption>{node.attrs.alt}</figcaption>}
    </NodeViewWrapper>
  );
}
const NoteImage = ImageExtension.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      assetId: { default: null },
      width: { default: 640 },
    };
  },
  parseHTML() {
    return [];
  },
  addNodeView() {
    return ReactNodeViewRenderer(ImageView);
  },
});
const extensions = () => [
  StarterKit.configure({
    heading: { levels: [1, 2, 3] },
    link: { openOnClick: false },
  }),
  Highlight,
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit.configure({ table: { resizable: false } }),
  NoteImage,
  Placeholder.configure({ placeholder: "写下此刻的想法…" }),
];
export function NotePreview({ body, label }: { body: DocNode; label: string }) {
  const editor = useEditor({
    extensions: extensions(),
    content: body,
    editable: false,
    editorProps: { attributes: { class: "prose", "aria-label": label } },
  });
  return <EditorContent editor={editor} />;
}
export function NoteEditor({
  note,
  onError,
  onSaving,
  onConflict,
}: {
  note: LocalRecord;
  onError: (s: string) => void;
  onSaving: (s: "saving" | "saved" | "error") => void;
  onConflict: (id: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const current = useRef(note);
  current.current = note;
  const [tick, setTick] = useState(0);
  const base = useRef(note.version);
  const expectedBody = useRef(note.data.body!);
  const saves = useRef(Promise.resolve());
  const pending = useRef(0);
  const failed = useRef(false);
  const target = useRef(note.id);
  const editor = useEditor({
    extensions: extensions(),
    content: note.data.body,
    editorProps: {
      attributes: {
        class: "prose",
        spellcheck: "false",
        "aria-label": "笔记正文",
      },
      handlePaste: (_view, event) => {
        const files = [...(event.clipboardData?.files || [])].filter((f) =>
          f.type.startsWith("image/"),
        );
        if (files.length) {
          event.preventDefault();
          void addImages(files);
          return true;
        }
        return false;
      },
      handleDrop: (_view, event) => {
        const files = [...(event.dataTransfer?.files || [])];
        if (files.length) {
          event.preventDefault();
          void addImages(files);
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: e }) => {
      pending.current++;
      failed.current = false;
      onSaving("saving");
      const next = e.getJSON() as DocNode;
      const previous = expectedBody.current;
      expectedBody.current = next;
      const version = base.current;
      saves.current = saves.current
        .then(async () => {
          const id = await saveBody(target.current, next, version, previous);
          if (id !== target.current) {
            target.current = id;
            onConflict(id);
            onError("检测到远端更新，本次编辑已保存在冲突副本");
          }
        })
        .catch((e) => {
          failed.current = true;
          onError("本机保存失败，请保留页面并复制正文：" + e.message);
        })
        .finally(() => {
          pending.current--;
          if (!pending.current) onSaving(failed.current ? "error" : "saved");
        });
    },
    onSelectionUpdate: () => setTick((x) => x + 1),
    onTransaction: () => setTick((x) => x + 1),
  });
  async function addImages(files: File[]) {
    if (!editor) return;
    for (const file of files) {
      try {
        const id = await importImage(file);
        editor
          .chain()
          .focus()
          .insertContent({
            type: "image",
            attrs: { assetId: id, src: "asset:" + id, width: 640 },
          })
          .run();
      } catch (e) {
        onError(e instanceof Error ? e.message : "图片上传失败");
      }
    }
  }
  useEffect(() => {
    if (editor && !editor.isFocused && !pending.current && !failed.current) {
      if (JSON.stringify(editor.getJSON()) !== JSON.stringify(note.data.body))
        editor.commands.setContent(note.data.body!, { emitUpdate: false });
      base.current = note.version;
      expectedBody.current = note.data.body!;
    }
  }, [note.version, note.data.body, editor]);
  if (!editor) return null;
  const tools = [
    {
      label: "加粗",
      Icon: Bold,
      active: editor.isActive("bold"),
      action: () => editor.chain().focus().toggleBold().run(),
    },
    {
      label: "斜体",
      Icon: Italic,
      active: editor.isActive("italic"),
      action: () => editor.chain().focus().toggleItalic().run(),
    },
    {
      label: "删除线",
      Icon: Strikethrough,
      active: editor.isActive("strike"),
      action: () => editor.chain().focus().toggleStrike().run(),
    },
    {
      label: "高亮",
      Icon: Highlighter,
      active: editor.isActive("highlight"),
      action: () => editor.chain().focus().toggleHighlight().run(),
    },
    {
      label: "无序列表",
      Icon: List,
      active: editor.isActive("bulletList"),
      action: () => editor.chain().focus().toggleBulletList().run(),
    },
    {
      label: "有序列表",
      Icon: ListOrdered,
      active: editor.isActive("orderedList"),
      action: () => editor.chain().focus().toggleOrderedList().run(),
    },
    {
      label: "待办清单",
      Icon: ListTodo,
      active: editor.isActive("taskList"),
      action: () => editor.chain().focus().toggleTaskList().run(),
    },
    {
      label: "引用",
      Icon: Quote,
      active: editor.isActive("blockquote"),
      action: () => editor.chain().focus().toggleBlockquote().run(),
    },
    {
      label: "代码块",
      Icon: Code2,
      active: editor.isActive("codeBlock"),
      action: () => editor.chain().focus().toggleCodeBlock().run(),
    },
    {
      label: "插入表格",
      Icon: Table2,
      action: () =>
        editor
          .chain()
          .focus()
          .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
          .run(),
    },
    {
      label: "插入图片",
      Icon: ImagePlus,
      action: () => input.current?.click(),
    },
    {
      label: "插入链接",
      Icon: Link2,
      action: async () => {
        const url = await ask(
          "输入 HTTPS 链接",
          editor.getAttributes("link").href || "https://",
        );
        if (url === null) return;
        if (!url) editor.chain().focus().unsetLink().run();
        else if (/^(https?:\/\/|mailto:)/i.test(url))
          editor.chain().focus().setLink({ href: url }).run();
        else onError("请填写 HTTP、HTTPS 或邮件链接");
      },
    },
    {
      label: "分隔线",
      Icon: Minus,
      action: () => editor.chain().focus().setHorizontalRule().run(),
    },
  ];
  return (
    <div className="editor-container" data-selection={tick}>
      <div className="toolbar" role="toolbar" aria-label="文本格式">
        <select
          aria-label="段落格式"
          value={
            editor.isActive("heading")
              ? editor.getAttributes("heading").level
              : 0
          }
          onChange={(e) => {
            const v = Number(e.target.value);
            if (v)
              editor
                .chain()
                .focus()
                .toggleHeading({ level: v as 1 | 2 | 3 })
                .run();
            else editor.chain().focus().setParagraph().run();
          }}
        >
          <option value="0">正文</option>
          <option value="1">标题 1</option>
          <option value="2">标题 2</option>
          <option value="3">标题 3</option>
        </select>
        <span className="separator" />
        {tools.map(({ label, Icon, active, action }) => (
          <button
            key={label}
            aria-label={label}
            title={label}
            aria-pressed={active || false}
            className={active ? "active" : ""}
            onMouseDown={(e) => e.preventDefault()}
            onClick={action}
          >
            <Icon size={17} />
          </button>
        ))}
        <span className="separator" />
        <button
          aria-label="撤销"
          title="撤销"
          onClick={() => editor.chain().focus().undo().run()}
        >
          <Undo2 size={17} />
        </button>
        <button
          aria-label="重做"
          title="重做"
          onClick={() => editor.chain().focus().redo().run()}
        >
          <Redo2 size={17} />
        </button>
      </div>
      {editor.isActive("table") && (
        <div className="table-actions">
          <button onClick={() => editor.chain().focus().addRowAfter().run()}>
            添加行
          </button>
          <button onClick={() => editor.chain().focus().addColumnAfter().run()}>
            添加列
          </button>
          <button onClick={() => editor.chain().focus().deleteRow().run()}>
            删除行
          </button>
          <button onClick={() => editor.chain().focus().deleteColumn().run()}>
            删除列
          </button>
          <button onClick={() => editor.chain().focus().deleteTable().run()}>
            删除表格
          </button>
        </div>
      )}
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        multiple
        hidden
        onChange={(e) => {
          void addImages([...(e.target.files || [])]);
          e.target.value = "";
        }}
      />
      <EditorContent editor={editor} />
    </div>
  );
}
