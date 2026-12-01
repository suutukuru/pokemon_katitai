import { useId, useMemo, useState } from "react";

export interface SearchOption {
  id: string;
  name: string;
  /** small text after the name (usage share, "ほかのポケモンが持っている" …) */
  hint?: string;
  disabled?: boolean;
  /** extra text the search also matches (English name …) */
  alt?: string;
}

/** Katakana → hiragana, lower case, no spaces: 「おぼん」 finds 「オボンのみ」. */
export function normalize(s: string): string {
  return s
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .toLowerCase()
    .replace(/[\s・()（）]/g, "");
}

/**
 * A text field that finds an option as you type (Japanese name, either kana, or English) and
 * lists the matches to tap. With nothing typed it shows the first options (most used first).
 */
export function SearchSelect({
  id,
  label,
  value,
  options,
  onChange,
  placeholder,
  emptyLabel,
  limit = 30,
}: {
  id: string;
  label: string;
  value: string;
  options: SearchOption[];
  onChange: (id: string) => void;
  placeholder?: string;
  /** when given, an option to clear the value */
  emptyLabel?: string;
  limit?: number;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const listId = useId();
  const current = options.find((o) => o.id === value);
  const matches = useMemo(() => {
    const q = normalize(query);
    const hit = q
      ? options.filter(
          (o) =>
            normalize(o.name).includes(q) ||
            o.id.includes(q) ||
            (o.alt ? normalize(o.alt).includes(q) : false),
        )
      : options;
    // names that start with the query first
    return q
      ? [...hit].sort(
          (a, b) =>
            Number(!normalize(a.name).startsWith(q)) - Number(!normalize(b.name).startsWith(q)),
        )
      : hit;
  }, [query, options]);
  const pick = (v: string) => {
    onChange(v);
    setQuery("");
    setOpen(false);
  };
  return (
    <div className="ss">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        autoComplete="off"
        value={open ? query : (current?.name ?? (value ? value : ""))}
        placeholder={open ? (current?.name ?? placeholder) : (placeholder ?? emptyLabel)}
        onFocus={() => {
          setQuery("");
          setOpen(true);
        }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            const first = matches.find((o) => !o.disabled);
            if (first) {
              e.preventDefault();
              pick(first.id);
            }
          } else if (e.key === "Escape") setOpen(false);
        }}
      />
      {open && (
        <ul className="ss-list" id={listId} role="listbox" aria-label={label}>
          {emptyLabel && !query && (
            <li>
              <button
                role="option"
                aria-selected={!value}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick("")}
              >
                {emptyLabel}
              </button>
            </li>
          )}
          {matches.slice(0, limit).map((o) => (
            <li key={o.id}>
              <button
                role="option"
                aria-selected={o.id === value}
                disabled={o.disabled}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(o.id)}
              >
                <span>{o.name}</span>
                {o.hint && <small>{o.hint}</small>}
              </button>
            </li>
          ))}
          {matches.length === 0 && <li className="sub">見つかりません</li>}
          {matches.length > limit && (
            <li className="sub">ほか{matches.length - limit}件（続けて入力すると絞り込めます）</li>
          )}
        </ul>
      )}
    </div>
  );
}
