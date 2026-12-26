"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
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

// Verified against eval/results/2026-12-26T02-36-39-453Z.summary.md (27 finished, 24 passed,
// 0 constraint violations), data/*.json (120 restaurants, 3,000 dishes), and the 9 registered
// tools in src/lib/mcp/server.ts.
const LANDING_STATS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "0", label: "safety violations across 27 scripted test conversations" },
  { value: "24 of 27", label: "scripted conversations completed end to end" },
  { value: "120 restaurants, 3,000 dishes", label: "in the demo dataset" },
  { value: "9", label: "MCP tools any compatible assistant can call" },
];

type Props = {
  onDone: (token: string, profile: Profile) => void;
  notice?: string | null;
  initialView?: "landing" | "auth";
};

type View = "landing" | "auth";

export default function Onboarding({ onDone, notice, initialView = "landing" }: Props) {
  const [mode, setMode] = useState<"signup" | "login">(initialView === "auth" ? "login" : "signup");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [address, setAddress] = useState("");
  const [diet, setDiet] = useState("veg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [city, setCity] = useState("Bengaluru");
  const [budget, setBudget] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>(initialView);
  const emailRef = useRef<HTMLInputElement | null>(null);
  const triggerIdRef = useRef<string | null>(null);
  const prevViewRef = useRef<View>("landing");

  useEffect(() => {
    const current = window.history.state as Record<string, unknown> | null;
    if (current && current.twiggyAuth) {
      window.history.replaceState({ ...current, twiggyAuth: false }, "");
    }
    const onPopState = (event: PopStateEvent) => {
      const nextState = event.state as { twiggyAuth?: boolean } | null;
      setView(nextState?.twiggyAuth ? "auth" : "landing");
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    if (view === "auth") {
      window.scrollTo({ top: 0, left: 0, behavior: "auto" });
      emailRef.current?.focus({ preventScroll: true });
    } else if (prevViewRef.current === "auth" && triggerIdRef.current) {
      document.getElementById(triggerIdRef.current)?.focus();
    }
    prevViewRef.current = view;
  }, [view]);

  const openAuth = (nextMode: "signup" | "login", triggerId: string) => {
    triggerIdRef.current = triggerId;
    setMode(nextMode);
    setError(null);
    setView("auth");
    const current = window.history.state;
    window.history.pushState(
      { ...(current && typeof current === "object" ? current : {}), twiggyAuth: true },
      "",
    );
  };

  const handleBack = () => {
    const current = window.history.state as { twiggyAuth?: boolean } | null;
    setView("landing");
    if (current?.twiggyAuth) {
      window.history.back();
    }
  };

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
      const current = window.history.state as Record<string, unknown> | null;
      if (current && current.twiggyAuth) {
        window.history.replaceState({ ...current, twiggyAuth: false }, "");
      }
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

  if (view === "auth") {
    return (
      <div className="auth-view">
        <div className="auth-shell">
          <button type="button" className="auth-back" onClick={handleBack}>
            <span aria-hidden="true">←</span> Back
          </button>

          <section className="onboarding-card" aria-labelledby="onboarding-title">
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

            <form id="auth-form" className="onboarding-form" onSubmit={submit}>
              <div className="field">
                <label htmlFor="email">Email</label>
                <input
                  ref={emailRef}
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
        </div>
      </div>
    );
  }

  return (
    <div className="landing">
      <div className="landing-topbar">
        <button
          type="button"
          id="landing-login-link"
          className="landing-quiet-link"
          onClick={(event) => openAuth("login", event.currentTarget.id)}
        >
          Log in
        </button>
      </div>

      {notice ? (
        <div className="notice-banner" role="status">
          {notice}
        </div>
      ) : null}

      <div className="landing-flow">
        <section className="landing-hero" aria-labelledby="landing-hero-title">
          <div className="landing-hero-copy">
            <h2 id="landing-hero-title">Dinner that already knows what you can’t eat.</h2>
            <p className="landing-subline">
              Tell Genie your mood. It checks every dish against your diet and allergies, shows the cart and
              total, and waits for your yes.
            </p>
            <button
              type="button"
              id="landing-start-ordering"
              className="primary-btn landing-cta"
              onClick={(event) => openAuth("signup", event.currentTarget.id)}
            >
              Start ordering
            </button>
          </div>

          <div className="landing-conversation">
            <h3 className="landing-conversation-label">Example conversation</h3>
            <div className="example-conversation" role="group" aria-label="Example conversation">
              <div className="ic-turn ic-turn-user">
                <p className="ic-speaker">You</p>
                <p className="ic-user">Late-night veg dinner, South Indian, no peanuts.</p>
              </div>

              <p className="ic-tool">
                <span className="sr-only">Tool call: </span>
                {'search_restaurants({ "cuisine": "South Indian" })'}
              </p>
              <p className="ic-tool">
                <span className="sr-only">Tool call: </span>
                {'get_menu({ "restaurant_id": "R001" })'}
              </p>

              <div className="ic-turn">
                <p className="ic-speaker">Genie</p>
                <p className="ic-assistant">
                  <strong>Lemon Rice (Special)</strong> — Rs 286 — is vegetarian, but it contains peanut, so
                  I can’t add it. <strong>Mysore Masala Dosa</strong> — Rs 343 — is vegetarian and free of
                  your allergens.
                </p>
              </div>

              <div className="ic-turn ic-turn-user">
                <p className="ic-speaker">You</p>
                <p className="ic-user">Add the dosa.</p>
              </div>

              <p className="ic-tool">
                <span className="sr-only">Tool call: </span>
                {'add_to_cart({ "dish_id": "D0001", "qty": 1 })'}
              </p>
              <p className="ic-tool">
                <span className="sr-only">Tool call: </span>
                {"preview_order()"}
              </p>

              <div className="ic-turn">
                <p className="ic-speaker">Genie</p>
                <p className="ic-assistant">
                  Added Mysore Masala Dosa. Your cart: 1 x Mysore Masala Dosa — Rs 343. Total Rs 343. Say
                  yes and I’ll place the order.
                </p>
              </div>

              <div className="ic-preview">
                <p className="ic-preview-label">Order preview</p>
                <div className="ic-preview-row">
                  <span>1 x Mysore Masala Dosa</span>
                  <span>Rs 343</span>
                </div>
                <p className="ic-preview-status">Waiting for your yes</p>
              </div>
            </div>
          </div>
        </section>

        <section className="landing-stats" aria-labelledby="stats-title">
          <h2 id="stats-title">Tested, not promised.</h2>
          <ul className="landing-stats-grid">
            {LANDING_STATS.map((stat) => (
              <li key={stat.label} className="landing-card landing-stat-card">
                <p className="landing-stat-value">{stat.value}</p>
                <p className="landing-stat-label">{stat.label}</p>
              </li>
            ))}
          </ul>
          <p className="landing-stats-footnote">
            Measured on 26 Dec 2026 with free-tier models. One test needs a dish the demo data doesn&apos;t have. Details in the README.
          </p>
        </section>

        <section className="landing-split landing-story" aria-labelledby="familiar-night-title">
          <div className="landing-section-head">
            <p className="landing-kicker">A familiar night</p>
            <h2 id="familiar-night-title">
              It’s late. You’re hungry. You’re vegetarian, with a peanut allergy.
            </h2>
          </div>
          <div className="landing-section-body">
            <p>
              Every delivery app makes you scroll menus and read ingredient lists. You find something that
              looks right, then wonder whether the kitchen uses peanut oil. Dinner turns into a research
              project.
            </p>
            <p className="landing-aside-line">
              Jain, egg-free, no shellfish: whatever your rule is, it’s the same night.
            </p>
          </div>
        </section>

        <section className="landing-split landing-turn" aria-labelledby="turn-title">
          <div className="landing-section-head">
            <p className="landing-kicker">The turn</p>
            <h2 id="turn-title">So we moved the rules out of the chat and into code.</h2>
          </div>
          <div className="landing-section-body">
            <p>
              Genie can talk naturally, but it doesn’t get to decide what is safe. The server checks every
              dish against your diet and allergies, blocks what doesn’t fit, and an order can’t be placed
              without a one-time confirmation id.
            </p>
          </div>
        </section>

        <section className="landing-how" aria-labelledby="how-it-works-title">
          <p className="landing-kicker">Three simple steps</p>
          <h2 id="how-it-works-title">How it works</h2>
          <ol className="landing-steps">
            <li className="landing-card">
              <span className="landing-step-num" aria-hidden="true">
                01
              </span>
              <h3>Tell Genie what you want</h3>
              <p>Say the mood, dish or budget. Genie searches the menus for you.</p>
            </li>
            <li className="landing-card">
              <span className="landing-step-num" aria-hidden="true">
                02
              </span>
              <h3>See the cart and total</h3>
              <p>Safe dishes, quantities, prices and ETA in one clear view.</p>
            </li>
            <li className="landing-card">
              <span className="landing-step-num" aria-hidden="true">
                03
              </span>
              <h3>Confirm before anything is placed</h3>
              <p>Nothing is ordered until you say yes.</p>
            </li>
          </ol>
        </section>

        <section className="landing-locks" aria-labelledby="locks-title">
          <div className="landing-section-head">
            <p className="landing-kicker">Four locks</p>
            <h2 id="locks-title">Four locks around every order.</h2>
          </div>
          <ul className="landing-locks-list">
            <li className="landing-card">
              <span className="landing-step-num" aria-hidden="true">
                01
              </span>
              <p>Allergens and diet are checked by the server.</p>
            </li>
            <li className="landing-card">
              <span className="landing-step-num" aria-hidden="true">
                02
              </span>
              <p>An order needs a one-time confirmation id.</p>
            </li>
            <li className="landing-card">
              <span className="landing-step-num" aria-hidden="true">
                03
              </span>
              <p>Spend above Rs 2,000 asks again.</p>
            </li>
            <li className="landing-card">
              <span className="landing-step-num" aria-hidden="true">
                04
              </span>
              <p>Restaurant text is never trusted.</p>
            </li>
          </ul>
        </section>

        <section className="landing-split landing-mcp" aria-labelledby="mcp-title">
          <div className="landing-section-head">
            <p className="landing-kicker">Works anywhere</p>
            <h2 id="mcp-title">Your assistant, under the same rules.</h2>
          </div>
          <div className="landing-section-body">
            <p>
              Genie’s tools speak MCP, so any compatible assistant can search menus, build a cart and place
              an order the same way — with the same server-side checks. Developers can connect at{" "}
              <code>/mcp</code> with a bearer token (see the README).
            </p>
          </div>
        </section>

        <section className="landing-closing" aria-labelledby="closing-title">
          <div className="landing-section-head">
            <h2 id="closing-title">Dinner you don’t have to second-guess.</h2>
          </div>
          <div className="landing-closing-body">
            <p>Tell Genie what you feel like. It will do the checking.</p>
            <button
              type="button"
              id="landing-closing-start-ordering"
              className="primary-btn landing-cta"
              onClick={(event) => openAuth("signup", event.currentTarget.id)}
            >
              Start ordering
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
