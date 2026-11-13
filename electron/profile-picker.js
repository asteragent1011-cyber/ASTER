// Launch-time profile picker. Runs sandboxed with only window.asterProfilePicker.
// Returning people unlock with their PIN on the spot; "Sign in with Gmail"
// emails a code that opens (or creates) the profile bound to that address.
(() => {
  const api = window.asterProfilePicker;
  const $ = (id) => document.getElementById(id);
  const views = ["list-view", "unlock", "email-form", "code-form", "pin-form", "account-form", "waiting-view"];
  const error = $("error");
  let selected = null; // profile being unlocked with its PIN
  let email = "";
  let signedIn = null; // result of a proven email: { profileId, name, created, locked }
  let emailMode = null; // "supabase" (password / emailed link) or "code"
  let ticket = null; // pending Supabase link

  const message = (value) => {
    const text = String(value?.message ?? value ?? "");
    // Electron prefixes errors thrown in main with the channel name.
    error.textContent = text.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
  };

  function show(view, focus) {
    for (const id of views) $(id).hidden = id !== view;
    message("");
    if (focus) {
      $(focus).value = "";
      $(focus).focus();
    }
  }

  const digits = (input, max) => input.addEventListener("input", () => {
    input.value = input.value.replace(/\D/g, "").slice(0, max);
  });
  digits($("passcode"), 6);
  digits($("new-pin"), 6);
  digits($("code"), 8);

  async function open(id, passcode) {
    try {
      await api.choose(id, passcode);
    } catch (failure) {
      message(failure);
      if (!$("unlock").hidden) {
        $("passcode").value = "";
        $("passcode").focus();
      }
    }
  }

  function showUnlock(profile) {
    selected = profile;
    $("unlock-label").textContent = `PIN for ${profile.name}`;
    show("unlock", "passcode");
  }

  for (const back of document.querySelectorAll(".back")) {
    back.addEventListener("click", () => show("list-view"));
  }
  $("unlock").addEventListener("submit", (event) => {
    event.preventDefault();
    if (selected) void open(selected.id, $("passcode").value);
  });
  const startEmail = () => (emailMode === "supabase" ? show("account-form", "account-email") : show("email-form", "email"));
  $("email-signin").addEventListener("click", startEmail);
  $("forgot").addEventListener("click", () => {
    startEmail();
    if (selected?.email) $(emailMode === "supabase" ? "account-email" : "email").value = selected.email;
  });

  // After sign-in (password now, or once the emailed link is opened):
  // a new profile, or one reopened after a forgotten PIN, may set a PIN.
  function afterSignIn(result) {
    signedIn = result;
    if (signedIn.created || signedIn.locked) {
      $("pin-label").textContent = signedIn.created
        ? `Welcome, ${signedIn.name}. Set a PIN for quick unlock`
        : `Set a new PIN for ${signedIn.name}`;
      show("pin-form", "new-pin");
      return;
    }
    void open(signedIn.profileId);
  }

  async function account(method) {
    message("");
    try {
      const started = await api.accountStart({ method, email: $("account-email").value, password: $("account-password").value });
      $("account-password").value = "";
      if (started.status === "signed-in") return afterSignIn(started.result);
      ticket = started.ticket;
      $("waiting-text").textContent = `Open the link we sent to ${started.email} on this Mac to continue.`;
      show("waiting-view");
      const result = await api.accountWait(started.ticket);
      ticket = null;
      afterSignIn(result);
    } catch (failure) {
      ticket = null;
      if (!$("waiting-view").hidden) show("account-form");
      message(failure);
    }
  }
  $("account-form").addEventListener("submit", (event) => {
    event.preventDefault();
    void account("password");
  });
  $("account-link").addEventListener("click", () => void account("link"));
  $("account-signup").addEventListener("click", () => void account("signup"));
  $("waiting-cancel").addEventListener("click", () => {
    if (ticket) void api.accountCancel(ticket);
    ticket = null;
    show("account-form");
  });
  $("email-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      ({ email } = await api.emailStart($("email").value));
      $("code-label").textContent = `The 8-digit code sent to ${email}`;
      show("code-form", "code");
    } catch (failure) {
      message(failure);
    }
  });
  $("code-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      signedIn = await api.emailVerify(email, $("code").value);
    } catch (failure) {
      message(failure);
      return;
    }
    // New profile, or someone back in after a forgotten PIN: offer a PIN.
    if (signedIn.created || signedIn.locked) {
      $("pin-label").textContent = signedIn.created
        ? `Welcome, ${signedIn.name}. Set a PIN for quick unlock`
        : `Set a new PIN for ${signedIn.name}`;
      show("pin-form", "new-pin");
      return;
    }
    void open(signedIn.profileId);
  });
  $("pin-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const pin = $("new-pin").value;
    if (pin && !/^\d{4,6}$/.test(pin)) return message("A PIN is 4 to 6 digits.");
    try {
      if (pin) await api.setPin(signedIn.profileId, pin);
      // The proven email opens it once; no PIN asked right after setting it.
      await open(signedIn.profileId);
    } catch (failure) {
      message(failure);
    }
  });
  $("skip-pin").addEventListener("click", () => void open(signedIn.profileId));

  api.state().then(({ activeProfileId, profiles, emailSignIn, emailMode: mode }) => {
    emailMode = mode;
    $("email-signin").hidden = !emailSignIn;
    $("forgot").hidden = !emailSignIn;
    const list = $("profiles");
    const ordered = [...profiles].sort((a, b) => (a.id === activeProfileId ? -1 : b.id === activeProfileId ? 1 : 0));
    for (const profile of ordered) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      const avatar = document.createElement("span");
      avatar.className = "avatar";
      avatar.textContent = (profile.name.trim()[0] ?? "?").toUpperCase();
      const name = document.createElement("span");
      name.className = "name";
      name.textContent = profile.name;
      if (profile.email) {
        const address = document.createElement("span");
        address.className = "email";
        address.textContent = profile.email;
        name.append(address);
      }
      button.append(avatar, name);
      if (profile.locked) {
        const tag = document.createElement("span");
        tag.className = "tag";
        tag.textContent = "Locked";
        button.append(tag);
      }
      button.addEventListener("click", () => (profile.locked ? showUnlock(profile) : void open(profile.id)));
      item.append(button);
      list.append(item);
    }
    list.querySelector("button")?.focus();
    // One locked profile: there is nothing to choose, only a PIN to enter.
    if (profiles.length === 1 && profiles[0].locked) showUnlock(profiles[0]);
  }, message);
})();
