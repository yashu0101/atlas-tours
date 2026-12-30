import type { Metadata } from "next";
import SetPasswordForm from "@/components/SetPasswordForm";

export const metadata: Metadata = {
  title: "Set password",
  alternates: { canonical: "/set-password" },
  robots: { index: false },
};

/** N-24: where the links in the invite and reset emails lead (`/set-password#token=…`). */
export default function SetPasswordPage() {
  return <SetPasswordForm />;
}
