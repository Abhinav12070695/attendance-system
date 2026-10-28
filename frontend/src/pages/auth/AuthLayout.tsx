import type { ReactNode } from "react";
import { BrandMark } from "../../components/layout/Brand";
import { clockParts, getAppTimezone } from "../../lib/format";
import { useNow } from "../../lib/hooks";

function BigClock() {
  const now = useNow(1000);
  const { time, seconds, period, date } = clockParts(now);
  return (
    <div aria-hidden>
      <p className="text-[15px] font-medium text-muted">{date}</p>
      <p className="mt-2 flex items-baseline gap-3 font-extralight leading-none tracking-tight text-ink">
        <span className="text-[88px] xl:text-[112px]">{time}</span>
        <span className="flex flex-col text-2xl font-light text-muted">
          <span className="tabular-nums">{seconds}</span>
          <span className="text-base font-semibold text-subtle">{period}</span>
        </span>
      </p>
      <p className="mt-3 text-[13px] text-subtle">{getAppTimezone()}</p>
    </div>
  );
}

export function AuthLayout({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col lg:flex-row">
      <section className="relative hidden flex-1 flex-col justify-between overflow-hidden p-12 lg:flex">
        <div className="flex items-center gap-3">
          <BrandMark />
          <span className="text-base font-bold tracking-tight">Field Attendance</span>
        </div>
        <div className="max-w-xl">
          <BigClock />
          <p className="mt-10 max-w-md text-[15px] leading-relaxed text-muted">
            Every punch is checked against the employee's registered face before it is recorded, and the time comes from the server, not the device.
          </p>
        </div>
        <p className="text-[12.5px] text-subtle">Sign out when you finish on a shared device.</p>
      </section>

      <section className="flex flex-1 items-center justify-center px-4 py-10 short:py-4 lg:max-w-[560px] lg:px-12">
        <div className="w-full max-w-[400px]">
          <div className="mb-6 flex items-center gap-3 lg:hidden short:hidden">
            <BrandMark />
            <span className="text-base font-bold tracking-tight">Field Attendance</span>
          </div>
          <div className="glass rounded-panel p-6 sm:p-7 short:p-4">
            <h1 className="text-xl font-bold tracking-tight text-ink short:text-lg">{title}</h1>
            <p className="mt-1 text-[13.5px] text-muted short:hidden">{subtitle}</p>
            <div className="mt-6 short:mt-3">{children}</div>
          </div>
        </div>
      </section>
    </div>
  );
}
