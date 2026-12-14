"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, use, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  Building2,
  CheckSquare,
  FileText,
  Inbox as InboxIcon,
  LayoutDashboard,
  LogOut,
  Menu,
  Settings as SettingsIcon,
  Wallet,
  X,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { Avatar, cx } from "@/components/ui";

export type Role = "admin" | "manager" | "agent" | "read_only";

export type Profile = {
  id: string;
  organization_id: string;
  full_name: string;
  email: string;
  role: Role;
  avatar_url: string | null;
};

type AppContextValue = {
  supabase: SupabaseClient;
  session: Session;
  profile: Profile;
  canWrite: boolean;
  isManager: boolean;
  /** Apply a change to the signed-in profile (e.g. a new photo) without reloading. */
  updateProfile: (changes: Partial<Profile>) => void;
  // The API returns JSON whose shape depends on the route; callers read the fields they asked for.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  api: (path: string, init?: RequestInit & { json?: unknown }) => Promise<{ ok: boolean; status: number; data: any }>;
};

const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const value = use(AppContext);
  if (!value) throw new Error("useApp must be used inside <AppShell>");
  return value;
}

const ROLE_LABEL: Record<Role, string> = {
  admin: "Admin",
  manager: "Manager",
  agent: "Agent",
  read_only: "Read only",
};

export function AppShell({ children }: { children: ReactNode }) {
  const supabase = useMemo(() => createClient(), []);
  const router = useRouter();
  const pathname = usePathname();
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [counts, setCounts] = useState({ unread: 0, tasks: 0 });
  // Phones: the "More" sheet behind the bottom tab bar.
  const [moreOpen, setMoreOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load(current: Session | null) {
      if (!current) {
        router.replace("/login");
        return;
      }
      setSession(current);
      const { data, error } = await supabase
        .from("profiles")
        .select("id, organization_id, full_name, email, role, active, avatar_url")
        .eq("id", current.user.id)
        .single();
      if (cancelled) return;
      if (error || !data || !data.active) {
        setProblem("Your login works, but it has no active staff profile. Ask an admin to set you up.");
        return;
      }
      setProfile(data as Profile);
    }
    supabase.auth.getSession().then(({ data }) => load(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((_event, next) => {
      if (!next) router.replace("/login");
      else setSession(next);
    });
    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
    };
  }, [supabase, router]);

  // Sidebar badges: unread conversations and open tasks, kept live.
  const loadCounts = useCallback(async () => {
    const [unread, tasks] = await Promise.all([
      supabase
        .from("conversations")
        .select("id", { count: "exact", head: true })
        .gt("unread_count", 0)
        .in("status", ["open", "pending", "escalated"]),
      supabase
        .from("tasks")
        .select("id", { count: "exact", head: true })
        .not("status", "in", "(completed,cancelled)"),
    ]);
    setCounts({ unread: unread.count ?? 0, tasks: tasks.count ?? 0 });
  }, [supabase]);

  useEffect(() => {
    if (!profile) return;
    Promise.resolve().then(loadCounts);
    const sub = supabase
      .channel("sidebar-counts")
      .on("postgres_changes", { event: "*", schema: "public", table: "conversations" }, () => loadCounts())
      .on("postgres_changes", { event: "*", schema: "public", table: "tasks" }, () => loadCounts())
      .subscribe();
    return () => {
      supabase.removeChannel(sub);
    };
  }, [supabase, profile, loadCounts]);

  const api = useCallback<AppContextValue["api"]>(
    async (path, init = {}) => {
      const { data } = await supabase.auth.getSession();
      const { json, headers, ...rest } = init;
      const res = await fetch(path, {
        ...rest,
        method: rest.method ?? (json !== undefined ? "POST" : "GET"),
        headers: {
          ...(json !== undefined ? { "Content-Type": "application/json" } : {}),
          Authorization: `Bearer ${data.session?.access_token ?? ""}`,
          ...headers,
        },
        body: json !== undefined ? JSON.stringify(json) : rest.body,
      });
      const body = await res.json().catch(() => ({}));
      return { ok: res.ok, status: res.status, data: body };
    },
    [supabase],
  );

  if (problem) {
    return (
      <Centered>
        <p className="text-sm text-slate-700">{problem}</p>
        <button className="mt-4 text-sm font-medium text-indigo-600 hover:underline" onClick={() => supabase.auth.signOut()}>
          Sign out
        </button>
      </Centered>
    );
  }
  if (!session || !profile) {
    return (
      <Centered>
        <div className="h-5 w-5 animate-spin rounded-full border-2 border-slate-300 border-t-indigo-600" aria-label="Loading" />
      </Centered>
    );
  }

  const value: AppContextValue = {
    supabase,
    session,
    profile,
    canWrite: profile.role !== "read_only",
    isManager: profile.role === "admin" || profile.role === "manager",
    updateProfile: (changes) => setProfile((current) => (current ? { ...current, ...changes } : current)),
    api,
  };

  const nav = [
    { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
    { href: "/inbox", label: "Inbox", icon: InboxIcon, count: counts.unread },
    { href: "/tasks", label: "Tasks", icon: CheckSquare, count: counts.tasks },
    { href: "/properties", label: "Properties", icon: Building2 },
    { href: "/faq", label: "Saved replies", icon: BookOpen },
    // Money is for admins, managers and read-only (owner) logins, not agents.
    ...(profile.role !== "agent"
      ? [
          { href: "/incidents", label: "Incidents", icon: AlertTriangle },
          { href: "/reports", label: "Reports", icon: BarChart3 },
          { href: "/finance", label: "Finance", icon: Wallet },
          { href: "/invoices", label: "Invoices", icon: FileText },
        ]
      : []),
    { href: "/settings", label: "Settings", icon: SettingsIcon },
  ];

  // Phones: four main pages in a bottom tab bar (like WhatsApp), the rest under "More".
  const TAB_HREFS = ["/dashboard", "/inbox", "/tasks", "/properties"];
  const tabs = nav.filter((n) => TAB_HREFS.includes(n.href));
  const more = nav.filter((n) => !TAB_HREFS.includes(n.href));
  const moreActive = more.some((n) => pathname.startsWith(n.href));
  const badge = (n: number) => (n > 99 ? "99+" : String(n));

  return (
    <AppContext value={value}>
      <div className="fixed inset-0 flex overflow-hidden max-md:flex-col print:static print:block print:overflow-visible">
        <aside className="flex w-60 shrink-0 flex-col border-r border-slate-200 bg-white max-md:hidden print:hidden">
          <div className="flex h-14 items-center gap-2.5 border-b border-slate-100 px-4">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-sm font-bold text-white">G</span>
            <span className="font-semibold tracking-tight text-slate-900">Guest Inbox</span>
          </div>
          <nav className="flex-1 space-y-0.5 p-2">
            {nav.map((item) => {
              const active = pathname.startsWith(item.href);
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  title={item.label}
                  className={cx(
                    "flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition",
                    active ? "bg-indigo-50 text-indigo-700" : "text-slate-600 hover:bg-slate-50 hover:text-slate-900",
                  )}
                >
                  <Icon className="h-[18px] w-[18px] shrink-0" />
                  <span className="flex-1">{item.label}</span>
                  {!!item.count && (
                    <span
                      className={cx(
                        "rounded-full px-1.5 py-0.5 text-[11px] font-semibold",
                        active ? "bg-indigo-600 text-white" : "bg-slate-100 text-slate-700",
                      )}
                    >
                      {item.count}
                    </span>
                  )}
                </Link>
              );
            })}
          </nav>
          <div className="border-t border-slate-100 p-3">
            <div className="flex items-center gap-2.5">
              <Avatar name={profile.full_name} src={profile.avatar_url} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-slate-900">{profile.full_name}</p>
                <p className="text-xs text-slate-500">{ROLE_LABEL[profile.role]}</p>
              </div>
              <button
                onClick={() => supabase.auth.signOut()}
                className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label="Sign out"
                title="Sign out"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          </div>
        </aside>

        <main className="relative min-h-0 min-w-0 flex-1 overflow-hidden print:overflow-visible">{children}</main>

        {/* phones: bottom tab bar */}
        <nav className="flex shrink-0 border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] md:hidden print:hidden">
          {tabs.map((item) => {
            const active = pathname.startsWith(item.href);
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setMoreOpen(false)}
                className={cx("relative flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px] font-medium", active ? "text-indigo-700" : "text-slate-500")}
              >
                <Icon className="h-5 w-5" />
                {item.label}
                {!!item.count && (
                  <span className="absolute top-1 left-1/2 ml-1.5 min-w-4 rounded-full bg-indigo-600 px-1 text-center text-[10px] leading-4 font-semibold text-white">
                    {badge(item.count)}
                  </span>
                )}
              </Link>
            );
          })}
          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            className={cx("flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px] font-medium", moreActive ? "text-indigo-700" : "text-slate-500")}
          >
            <Menu className="h-5 w-5" />
            More
          </button>
        </nav>

        {/* phones: the rest of the pages, the signed-in person and Sign out */}
        {moreOpen && (
          <div className="fixed inset-0 z-50 flex items-end bg-slate-900/40 md:hidden" onClick={() => setMoreOpen(false)}>
            <div
              role="dialog"
              aria-modal="true"
              aria-label="More pages"
              className="w-full rounded-t-2xl bg-white pb-[env(safe-area-inset-bottom)] shadow-xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center gap-3 border-b border-slate-100 px-4 py-3">
                <Avatar name={profile.full_name} src={profile.avatar_url} size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-slate-900">{profile.full_name}</p>
                  <p className="text-xs text-slate-500">{ROLE_LABEL[profile.role]}</p>
                </div>
                <button type="button" onClick={() => setMoreOpen(false)} className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100" aria-label="Close">
                  <X className="h-5 w-5" />
                </button>
              </div>
              <div className="grid grid-cols-3 gap-1 p-3">
                {more.map((item) => {
                  const active = pathname.startsWith(item.href);
                  const Icon = item.icon;
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      onClick={() => setMoreOpen(false)}
                      className={cx(
                        "flex flex-col items-center gap-1.5 rounded-xl px-2 py-3 text-xs font-medium",
                        active ? "bg-indigo-50 text-indigo-700" : "text-slate-700 hover:bg-slate-50",
                      )}
                    >
                      <Icon className="h-5 w-5" />
                      {item.label}
                    </Link>
                  );
                })}
              </div>
              <div className="border-t border-slate-100 p-3">
                <button
                  type="button"
                  onClick={() => supabase.auth.signOut()}
                  className="flex w-full items-center justify-center gap-2 rounded-lg py-2.5 text-sm font-medium text-red-600 hover:bg-red-50"
                >
                  <LogOut className="h-4 w-4" /> Sign out
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </AppContext>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <div className="rounded-xl bg-white p-6 text-center shadow-sm ring-1 ring-slate-200">{children}</div>
    </div>
  );
}
