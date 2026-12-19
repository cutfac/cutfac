import type { OutlineBox } from "../../lib/style-check-outline.ts";
import { percent } from "../../lib/target.ts";

export function LayerOutlines({ boxes }: { boxes: readonly OutlineBox[] }) {
  if (boxes.length === 0) return null;

  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0">
      {boxes.map((box, index) => (
        <div
          key={index}
          style={{
            "--x": percent(box.left),
            "--y": percent(box.top),
            "--w": percent(box.width),
            "--h": percent(box.height),
          }}
          className="absolute top-(--y) left-(--x) h-(--h) w-(--w) rounded-sm border-2 border-selection"
        />
      ))}
    </div>
  );
}
