"use client";

import { useState, type FormEvent } from "react";
import type { Profile } from "@/lib/chat-types";

const DIETS = [
  { value: "veg", label: "Vegetarian" },
  { value: "jain", label: "Jain" },
  { value: "eggetarian", label: "Eggetarian" },
  { value: "nonveg", label: "Non-vegetarian" },
];

const ALLERGENS = [
  { value: "gluten", label: "Gluten" },
  { value: "tree_nut", label: "Tree nuts" },
  { value: "peanut", label: "Peanut" },
  { value: "soy", label: "Soy" },
  { value: "dairy", label: "Dairy" },
  { value: "egg", label: "Egg" },
  { value: "shellfish", label: "Shellfish" },
];

const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];

type Props = {
  onDone: (token: string, profile: Profile) => void;
  notice?: string | null;
};

export default function Onboarding({ onDone, notice }: Props) {
  const [mode, setMode] = useState<"signup" | "login">("signup");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [address, setAddress] = useState("");
  const [diet, setDiet] = useState("veg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [city, setCity] = useState("Bengaluru");
  const [budget, setBudget] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleAllergen = (value: string) => {
    setAllergens((current) =>
      current.includes(value) ? current.filter((item) => item !== value) : [...current, value],
    );
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError(null);
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError("Enter your email address.");
      return;
    }
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    const trimmedBudget = budget.trim();
    const budgetNumber = trimmedBudget ? Number(trimmedBudget) : undefined;
    if (mode === "signup" && budgetNumber !== undefined && (!Number.isInteger(budgetNumber) || budgetNumber < 1)) {
      setError("Enter a whole-number budget in rupees, or leave it empty.");
      return;
    }
    setBusy(true);
    try {
      const endpoint = mode === "login" ? "/api/auth/login" : "/api/auth/signup";
      const payload =
        mode === "login"
          ? { email: trimmedEmail, password }
          : {
              email: trimmedEmail,
              password,
              diet,
              allergens,
              city,
              ...(address.trim() ? { address: address.trim() } : {}),
              ...(budgetNumber !== undefined ? { budget: budgetNumber } : {}),
            };
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await response.json().catch(() => null)) as
        | { token?: unknown; user?: unknown; message?: unknown; hint?: unknown }
        | null;
      if (!response.ok) {
        const message =
          typeof body?.message === "string"
            ? body.message
            : mode === "login"
              ? "Invalid email or password."
              : "We could not create your profile. Check the details and try again.";
        const hint = typeof body?.hint === "string" ? ` ${body.hint}` : "";
        setError(`${message}${hint}`);
        return;
      }
      if (typeof body?.token !== "string" || !body.user || typeof body.user !== "object") {
        setError("The auth response was incomplete. Please try again.");
        return;
      }
      const user = body.user as Profile;
      onDone(body.token, {
        ...user,
        diet: typeof user.diet === "string" ? user.diet : diet,
        allergens: Array.isArray(user.allergens) ? user.allergens : allergens,
        city: typeof user.city === "string" ? user.city : city,
        budget: typeof user.budget === "number" ? user.budget : budgetNumber ?? null,
      });
    } catch {
      setError("We could not reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="onboarding-card" aria-labelledby="onboarding-title">
      <p className="eyebrow">First things first</p>
      <h2 id="onboarding-title">{mode === "login" ? "Log in to Genie" : "Tell Genie how you eat"}</h2>
      <p className="onboarding-copy">
        {mode === "login"
          ? "Log in with your email and password to pick up your saved preferences."
          : "Genie uses these preferences to filter every dish and never suggests something that breaks them."}
      </p>

      <div className="confirm-actions" role="tablist" aria-label="Authentication mode" style={{ marginBottom: "1rem" }}>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "signup"}
          className={mode === "signup" ? "primary-btn" : "secondary-btn"}
          onClick={() => {
            setMode("signup");
            setError(null);
          }}
        >
          Sign up
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "login"}
          className={mode === "login" ? "primary-btn" : "secondary-btn"}
          onClick={() => {
            setMode("login");
            setError(null);
          }}
        >
          Log in
        </button>
      </div>

      {notice ? (
        <div className="notice-banner" role="status">
          {notice}
        </div>
      ) : null}
      {error ? (
        <div className="error-banner" role="alert">
          {error}
        </div>
      ) : null}

      <form className="onboarding-form" onSubmit={submit}>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input
            id="email"
            type="email"
            autoComplete="email"
            required
            placeholder="you@example.com"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </div>

        <div className="field">
          <label htmlFor="password">Password</label>
          <input
            id="password"
            type="password"
            autoComplete={mode === "login" ? "current-password" : "new-password"}
            required
            minLength={8}
            placeholder="At least 8 characters"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </div>

        {mode === "signup" ? (
          <>
            <div className="field">
              <label htmlFor="diet">Diet</label>
              <select id="diet" value={diet} onChange={(event) => setDiet(event.target.value)}>
                {DIETS.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label htmlFor="city">City</label>
              <select id="city" value={city} onChange={(event) => setCity(event.target.value)}>
                {CITIES.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label htmlFor="address">
                Delivery address <span className="label-note">(optional)</span>
              </label>
              <input
                id="address"
                type="text"
                maxLength={200}
                placeholder={`${city} city centre`}
                value={address}
                onChange={(event) => setAddress(event.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="budget">
                Budget per order <span className="label-note">(optional, in rupees)</span>
              </label>
              <input
                id="budget"
                type="number"
                inputMode="numeric"
                min={1}
                step={1}
                placeholder="No limit"
                value={budget}
                onChange={(event) => setBudget(event.target.value)}
              />
            </div>

            <fieldset className="field allergen-field">
              <legend>Allergens to avoid</legend>
              <div className="chip-grid">
                {ALLERGENS.map((item) => {
                  const checked = allergens.includes(item.value);
                  return (
                    <label key={item.value} className={`check-chip ${checked ? "check-chip-on" : ""}`}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleAllergen(item.value)}
                      />
                      <span>{item.label}</span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          </>
        ) : null}

        <button type="submit" className="primary-btn" disabled={busy}>
          {busy ? "Setting up..." : mode === "login" ? "Log in" : "Start chatting"}
        </button>
      </form>
    </section>
  );
}
