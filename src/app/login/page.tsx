"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

import { OFFLINE, postJson } from "@/components/account-forms";
import AuthShell, { EmailField, PasswordField } from "@/components/AuthShell";

function loginError(status: number, message?: string): string {
  if (status === 0) return OFFLINE;
  if (status === 401) return "Email or password is wrong. Your browser may have filled in an old password. Type it again, or use Forgot password.";
  if (status === 429) return "Too many wrong tries. Wait 15 minutes, or use Forgot password.";
  return message || `Login failed (${status}). Please try again.`;
}

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true); setError("");
    const { status, data } = await postJson("/api/auth/login", { email, password });
    if (status === 200) router.push("/admin");
    else setError(loginError(status, data?.error));
    setLoading(false);
  }

  return (
    <AuthShell>
      <form onSubmit={handleLogin}>
        <h1>Admin login</h1>
        <p className="lg-sub">Sign in to manage the Atlas Tour &amp; Travels website.</p>
        {error && <div className="lg-error" role="alert">{error}</div>}
        <EmailField value={email} onChange={e => setEmail(e.target.value)} />
        <PasswordField label="Password" shown={showPassword} onToggle={() => setShowPassword(s => !s)}
          value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" placeholder="Enter password" />
        <Link href="/forgot-password" className="lg-forgot">Forgot password?</Link>
        <button type="submit" className="lg-submit" disabled={loading}>
          {loading ? "Signing in…" : "Sign in"}
        </button>
        <Link href="/" className="lg-back">Back to website</Link>
      </form>
    </AuthShell>
  );
}
