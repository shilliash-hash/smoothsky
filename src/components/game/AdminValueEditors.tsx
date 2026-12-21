import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { MISSION_CLASSES, isMissionClass } from "@/lib/missions";
import { parseIcaoList } from "@/lib/biz-hubs";

/** CR-95: editors for economy_config values that are not a number, a switch or a per-size array. The server re-checks the shape. */
type EditorProps = { id: string; value: string; onChange: (json: string) => void };

/** List of codes (e.g. mission_bizjet_hubs): one text box, any separator. */
export function CodeListEditor({ id, value, onChange }: EditorProps) {
  const [text, setText] = useState(() => (JSON.parse(value) as string[]).join(", "));
  return <div>
    <Textarea id={id} rows={6} spellCheck={false} className="readout text-xs uppercase" value={text}
      onChange={e => { setText(e.target.value); onChange(JSON.stringify(parseIcaoList(e.target.value))); }} />
    <p className="mt-1 text-[10px] text-muted-foreground">{parseIcaoList(text).length} airports · separate codes with commas or spaces</p>
  </div>;
}

/** Object of numbers (e.g. mission_class_*): one labelled number field per key. */
export function NumberMapEditor({ id, value, onChange }: EditorProps) {
  const map = JSON.parse(value) as Record<string, number>;
  return <div className="grid grid-cols-2 gap-2">
    {Object.entries(map).map(([key, item], index) => <label key={key} className="text-[10px] text-muted-foreground">
      {isMissionClass(key) ? MISSION_CLASSES[key].label : key.replaceAll("_", " ")}
      <Input id={index === 0 ? id : undefined} type="number" min={0} step="any" required className="readout mt-1 px-2" value={Number.isFinite(item) ? item : ""}
        onChange={e => onChange(JSON.stringify({ ...map, [key]: e.target.value === "" ? null : Number(e.target.value) }))} />
    </label>)}
  </div>;
}

/** Plain text (e.g. a date such as mx_overdue_enforce_from). */
export function TextValueEditor({ id, value, onChange }: EditorProps) {
  return <Input id={id} type="text" required className="readout" value={JSON.parse(value) as string} onChange={e => onChange(JSON.stringify(e.target.value))} />;
}

/** Anything nested: raw JSON; an invalid text is reported by the form on Save. */
export function JsonValueEditor({ id, value, onChange }: EditorProps) {
  return <Textarea id={id} rows={6} spellCheck={false} className="readout text-xs" value={value} onChange={e => onChange(e.target.value)} />;
}
