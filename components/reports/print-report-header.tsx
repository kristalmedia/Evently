import { KristalMark } from "@/components/layout/kristal-mark";

/** Branded header shown only on paper (hidden on screen): navy band with
 *  the Evently mark, report title and print time, then a row of "facts"
 *  chips (count, filters …). */
export function PrintReportHeader({
  title,
  facts,
  eyebrow = "Report",
  screen = false,
}: {
  /** Also show on screen (default: paper only). */
  screen?: boolean;
  title: string;
  /** Small caps line above the title (e.g. "Report", a quotation no). */
  eyebrow?: string;
  facts: (string | false | null | undefined)[];
}) {
  const printed = new Date().toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  return (
    <div className={(screen ? "block" : "hidden print:block") + " print:break-inside-avoid"}>
      <div className="flex items-center justify-between rounded-lg bg-[#0b2a4a] px-5 py-4 text-white">
        <div className="flex items-center gap-3">
          <KristalMark className="h-9 w-9 text-sky-300" />
          <div className="leading-tight">
            <div className="text-[0.6rem] font-mono uppercase tracking-[0.25em] text-sky-200">
              Kristal Media
            </div>
            <div className="text-xl font-semibold tracking-tight">Evently</div>
          </div>
        </div>
        <div className="text-right leading-tight">
          <div className="text-[0.6rem] font-mono uppercase tracking-[0.25em] text-sky-200">
            {eyebrow}
          </div>
          <div className="text-2xl font-bold tracking-tight">{title}</div>
          <div className="mt-0.5 text-[0.7rem] text-sky-100">Printed {printed}</div>
        </div>
      </div>
      <div className="h-1 rounded-b bg-gradient-to-r from-[#2f6fe4] via-sky-400 to-emerald-400" />
      <div className="mt-3 flex flex-wrap gap-2">
        {facts.filter(Boolean).map((f) => (
          <span
            key={f as string}
            className="rounded-full border border-[#2f6fe4]/30 bg-[#2f6fe4]/[0.07] px-3 py-0.5 text-[0.7rem] font-medium text-[#0b2a4a]"
          >
            {f}
          </span>
        ))}
      </div>
    </div>
  );
}
