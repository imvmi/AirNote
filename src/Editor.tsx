import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  EditorContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  useEditor,
  type NodeViewProps,
} from "@tiptap/react";
import { NodeSelection } from "@tiptap/pm/state";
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
  X,
  ArrowUp,
  ArrowDown,
} from "lucide-react";
import { imageBlob, importImage, saveBody } from "./db";
import { ask } from "./dialog";
import { ImeInput } from "./ImeInput";
import type { LocalRecord, DocNode } from "./types";
import {
  IMAGE_SIZES,
  MIN_WIDTH,
  MAX_WIDTH,
  MULTI_WIDTH,
  DEFAULT_WIDTH,
  imageFrameCss,
} from "./imageSize";
/**
 * 全屏查看图片。挂到 body 上，避免被编辑器里的定位/滚动容器困住。
 * 打开时（openLightbox）压入一条历史记录，iPhone 上的左滑返回、浏览器返回键都会关闭它；
 * 点关闭按钮、点任意空白处或按 Esc 也会关闭。
 */
function Lightbox({
  src,
  alt,
  onClose,
}: {
  src: string;
  alt: string;
  onClose: () => void;
}) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onPop = () => close.current();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") dismiss();
    };
    window.addEventListener("popstate", onPop);
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, []);
  // 打开时压入了一条历史记录（见 openLightbox），关闭时退掉它，交给 popstate 收尾。
  function dismiss() {
    if (history.state?.lightbox) history.back();
    else close.current();
  }
  return createPortal(
    <div
      className="lightbox"
      role="dialog"
      aria-modal="true"
      aria-label="图片预览"
      onClick={dismiss}
    >
      <button
        className="lightbox-close"
        aria-label="关闭图片预览"
        onClick={(e) => {
          e.stopPropagation();
          dismiss();
        }}
      >
        <X size={20} />
        关闭
      </button>
      <img src={src} alt={alt} />
      <p className="lightbox-hint">轻点任意处或左滑返回</p>
    </div>,
    document.body,
  );
}
function ImageView({
  node,
  updateAttributes,
  selected,
  editor,
  getPos,
}: NodeViewProps) {
  const [src, setSrc] = useState(""),
    [mime, setMime] = useState(""),
    [natural, setNatural] = useState(0),
    [error, setError] = useState(""),
    [retry, setRetry] = useState(0),
    [expanded, setExpanded] = useState(false),
    [more, setMore] = useState(false);
  useEffect(() => {
    if (!selected) setMore(false);
  }, [selected]);
  /** 在图片前/后插入空段落并把光标放进去；手机上光标很难停到图片上方。 */
  function insertParagraph(before: boolean) {
    const pos = getPos();
    if (typeof pos !== "number") return;
    const at = before ? pos : pos + node.nodeSize;
    editor
      .chain()
      .insertContentAt(at, { type: "paragraph" })
      .setTextSelection(at + 1)
      .focus()
      .run();
  }
  /** 与相邻的块（段落、图片等）交换位置；手机上拖拽不可靠，用按钮移动。 */
  function move(dir: -1 | 1) {
    const pos = getPos();
    if (typeof pos !== "number") return;
    const $pos = editor.state.doc.resolve(pos);
    const index = $pos.index();
    const sibling = $pos.parent.maybeChild(index + dir);
    if (!sibling) return;
    const to = dir < 0 ? pos - sibling.nodeSize : pos + sibling.nodeSize;
    const tr = editor.state.tr.delete(pos, pos + node.nodeSize);
    tr.insert(to, node);
    tr.setSelection(NodeSelection.create(tr.doc, to));
    tr.scrollIntoView();
    editor.view.dispatch(tr);
  }
  function remove() {
    const pos = getPos();
    if (typeof pos !== "number") return;
    editor
      .chain()
      .deleteRange({ from: pos, to: pos + node.nodeSize })
      .focus()
      .run();
  }
  function download() {
    if (!src) return;
    const ext =
      {
        "image/jpeg": "jpg",
        "image/png": "png",
        "image/gif": "gif",
        "image/webp": "webp",
      }[mime] || "png";
    const a = document.createElement("a");
    a.href = src;
    a.download =
      (node.attrs.alt || "图片-" + String(node.attrs.assetId).slice(0, 8))
        .replace(/[/\\:*?"<>|]/g, "_")
        .slice(0, 80) +
      "." +
      ext;
    a.click();
  }
  function openLightbox() {
    history.pushState({ lightbox: true }, "");
    setExpanded(true);
  }
  useEffect(() => {
    let active = true;
    let url = "";
    setError("");
    imageBlob(String(node.attrs.assetId))
      .then((b) => {
        url = URL.createObjectURL(b);
        if (active) {
          setSrc(url);
          setMime(b.type);
        }
      })
      .catch((e) => setError(e.message));
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [node.attrs.assetId, retry]);
  const width = Number(node.attrs.width) || DEFAULT_WIDTH;
  const original = natural
    ? Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, natural))
    : 0;
  const keep = (e: { preventDefault(): void }) => e.preventDefault();
  function canMove(dir: -1 | 1) {
    const pos = getPos();
    if (typeof pos !== "number") return false;
    const $pos = editor.state.doc.resolve(pos);
    return !!$pos.parent.maybeChild($pos.index() + dir);
  }
  return (
    <NodeViewWrapper
      className={"note-image " + (selected ? "selected" : "")}
      contentEditable={false}
    >
      {src ? (
        <img
          src={src}
          data-drag-handle=""
          draggable={editor.isEditable}
          title={editor.isEditable ? "拖动可调整位置" : undefined}
          loading="lazy"
          decoding="async"
          alt={node.attrs.alt || "笔记图片"}
          onLoad={(e) => setNatural(e.currentTarget.naturalWidth)}
          onDoubleClick={openLightbox}
        />
      ) : (
        <div className="image-placeholder">
          {error || "加载图片…"}
          {error && (
            <button onClick={() => setRetry((x) => x + 1)}>重试加载图片</button>
          )}
        </div>
      )}
      {expanded && src && (
        <Lightbox
          src={src}
          alt={node.attrs.alt || "图片预览"}
          onClose={() => setExpanded(false)}
        />
      )}
      {node.attrs.alt && <figcaption>{node.attrs.alt}</figcaption>}
      {selected && editor.isEditable && (
        <div className="image-menu" role="toolbar" aria-label="图片操作">
          <div className="image-menu-row" onMouseDown={keep}>
            {IMAGE_SIZES.map((s) => (
              <button
                key={s.label}
                aria-pressed={width === s.width}
                title={`宽 ${s.width}px`}
                onClick={() => updateAttributes({ width: s.width })}
              >
                {s.label}
              </button>
            ))}
            <button
              aria-pressed={!!original && width === original}
              title={original ? `原始宽度 ${natural}px` : "原始宽度"}
              disabled={!original}
              onClick={() => updateAttributes({ width: original })}
            >
              原始
            </button>
            <button
              className="icon-only"
              aria-label="上移"
              title="上移一段"
              disabled={!canMove(-1)}
              onClick={() => move(-1)}
            >
              <ArrowUp size={15} />
            </button>
            <button
              className="icon-only"
              aria-label="下移"
              title="下移一段"
              disabled={!canMove(1)}
              onClick={() => move(1)}
            >
              <ArrowDown size={15} />
            </button>
            <button onClick={openLightbox}>大图</button>
            <button disabled={!src} onClick={download}>
              下载
            </button>
            <button className="danger" onClick={remove}>
              删除
            </button>
            <button
              aria-expanded={more}
              aria-label="更多图片操作"
              onClick={() => setMore((x) => !x)}
            >
              {more ? "收起" : "更多"}
            </button>
          </div>
          {more && (
            <div className="image-menu-more">
              <ImeInput
                aria-label="图片说明"
                placeholder="图片说明"
                value={node.attrs.alt || ""}
                onCommit={(alt) => updateAttributes({ alt })}
              />
              <div className="image-menu-row" onMouseDown={keep}>
                <button onClick={() => insertParagraph(true)}>
                  在上方插入文字
                </button>
                <button onClick={() => insertParagraph(false)}>
                  在下方插入文字
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </NodeViewWrapper>
  );
}
const NoteImage = ImageExtension.extend({
  draggable: true,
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
    // 宽度设在 Tiptap 包的外层元素上：它是行内块，相邻图片才能并排，百分比宽度也有参照。
    return ReactNodeViewRenderer(ImageView, {
      attrs: ({ node }) => ({ style: imageFrameCss(node.attrs.width) }),
    });
  },
});
const extensions = () => [
  StarterKit.configure({
    heading: { levels: [1, 2, 3] },
    link: { openOnClick: false },
    dropcursor: { color: "var(--accent)", width: 2 },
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
    // 一次加入多张时默认用“中”号，两张一行并排；单张仍用“大”号。
    const width = files.length > 1 ? MULTI_WIDTH : DEFAULT_WIDTH;
    for (const file of files) {
      try {
        const id = await importImage(file);
        const image = {
          type: "image",
          attrs: { assetId: id, src: "asset:" + id, width },
        };
        // 选中了一张图片时接在它后面插入，而不是把它替换掉，这样新图能和它并排。
        const { selection } = editor.state;
        if (
          selection instanceof NodeSelection &&
          selection.node.type.name === "image"
        ) {
          const at = selection.to;
          editor
            .chain()
            .focus()
            .insertContentAt(at, image)
            .setNodeSelection(at)
            .run();
        } else editor.chain().focus().insertContent(image).run();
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
