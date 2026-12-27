import { ChevronDown, ChevronRight } from 'lucide-react';
import { ReactNode } from 'react';

interface CollapsibleSectionProps {
  title: string;
  icon: ReactNode;
  collapsed: boolean;
  onToggle: () => void;
  badge?: ReactNode;
  titleClassName?: string;
  children: ReactNode;
}

/**
 * Dark-workshop collapsible accordion card used across sidebar workflow sections.
 */
export function CollapsibleSection({
  title,
  icon,
  collapsed,
  onToggle,
  badge,
  titleClassName = 'text-slate-200',
  children,
}: CollapsibleSectionProps) {
  return (
    <section className="space-y-2 rounded border border-slate-800 bg-slate-950/60 p-3">
      <button
        type="button"
        aria-expanded={!collapsed}
        onClick={onToggle}
        className={`w-full flex items-center justify-between gap-2 text-xs font-medium hover:text-white transition ${titleClassName}`}
      >
        <span className="flex items-center gap-1.5 min-w-0">
          {collapsed ? (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          )}
          <span className="shrink-0">{icon}</span>
          <span className="truncate">{title}</span>
        </span>
        {badge && <span className="shrink-0">{badge}</span>}
      </button>
      {!collapsed && children}
    </section>
  );
}
