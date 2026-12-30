import type { Metadata } from "next";
import ForgotPasswordForm from "@/components/ForgotPasswordForm";

export const metadata: Metadata = {
  title: "Forgot password",
  alternates: { canonical: "/forgot-password" },
  robots: { index: false },
};

/** N-24: asks for a link to choose a new admin password (POST /api/auth/forgot-password). */
export default function ForgotPasswordPage() {
  return <ForgotPasswordForm />;
}
