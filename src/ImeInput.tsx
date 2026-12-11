import { useEffect, useRef, useState, type InputHTMLAttributes } from "react";

type Props = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "value" | "onChange" | "defaultValue"
> & {
  value: string;
  onCommit: (value: string) => void;
};

/**
 * 输入法友好的文本框。
 *
 * 外部值是异步写入（IndexedDB）后才回流的，若直接当受控 value 用，React 会在
 * 每次输入后把框里的内容改回旧值，打断中文输入法的组字过程（iOS 笔画/拼音键盘
 * 会把 ㇇丨丿 这类笔画直接上屏）。这里用本地状态承接输入，组字期间不提交，
 * 组字结束（选中候选字）后才把最终文本交给 onCommit。
 */
export function ImeInput({ value, onCommit, ...rest }: Props) {
  const [local, setLocal] = useState(value);
  const composing = useRef(false);
  const sent = useRef(value);
  const el = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (composing.current) return;
    const focused = document.activeElement === el.current;
    // 聚焦编辑时，只接受与自己提交一致的回流值，避免旧值覆盖正在输入的内容。
    if (!focused || value === sent.current) {
      sent.current = value;
      setLocal(value);
    }
  }, [value]);

  function commit(next: string) {
    if (next === sent.current) return;
    sent.current = next;
    onCommit(next);
  }

  return (
    <input
      {...rest}
      ref={el}
      value={local}
      onCompositionStart={() => {
        composing.current = true;
      }}
      onCompositionEnd={(e) => {
        composing.current = false;
        setLocal(e.currentTarget.value);
        commit(e.currentTarget.value);
      }}
      onChange={(e) => {
        setLocal(e.target.value);
        const native = e.nativeEvent as InputEvent;
        if (!composing.current && !native.isComposing) commit(e.target.value);
      }}
      onBlur={(e) => {
        composing.current = false;
        commit(e.currentTarget.value);
        rest.onBlur?.(e);
      }}
    />
  );
}
