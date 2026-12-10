import { redirect } from "next/navigation";

/** /settings opens the first submenu. */
export default function SettingsPage() {
  redirect("/settings/notifications");
}
