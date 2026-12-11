"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Bell, Clock, Mail, Plug, SlidersHorizontal } from "lucide-react";
import { cn } from "@/lib/utils";

const ITEMS = [
  { href: "/settings/system", label: "System settings", icon: SlidersHorizontal },
  { href: "/settings/notifications", label: "Notifications", icon: Bell },
  { href: "/settings/email", label: "Email delivery", icon: Mail },
  { href: "/settings/sign-in", label: "Sign-in & sessions", icon: Clock },
  { href: "/settings/integrations", label: "Integrations", icon: Plug },
];

/** Settings submenu: vertical on desktop, a scrollable row on mobile. */
export function SettingsNav() {
  const pathname = usePathname();
  return (
    <nav className="flex gap-1 overflow-x-auto md:flex-col md:overflow-visible">
      {ITEMS.map(({ href, label, icon: Icon }) => {
        const active = pathname === href || pathname.endsWith(href);
        return (
          <Link
            key={href}
            href={href}
            className={cn(
              "flex shrink-0 items-center gap-2 rounded-md px-3 py-2 text-sm transition-colors",
              active
                ? "bg-primary/10 font-medium text-primary"
                : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            <Icon className="h-4 w-4" />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
