// Login-only code is isolated here so a dashboard error cannot disable sign-in.
(() => {
  const form = document.getElementById("loginForm");
  const error = document.getElementById("loginError");

  // Addresses ending in #login show the login form; others show the welcome page.
  const welcomeScreen = document.getElementById("welcomeScreen");
  const loginScreen = document.getElementById("loginScreen");
  const patrolCar = document.querySelector(".login-art");
  function showEntrance() {
    if (!document.getElementById("appShell").classList.contains("hidden")) return;
    const loggingIn = location.hash === "#login";
    welcomeScreen.classList.toggle("hidden", loggingIn);
    loginScreen.classList.toggle("hidden", !loggingIn);
    // Both screens share one drawing.
    document.querySelector(loggingIn ? "#loginScreen .login-brand" : ".welcome-hero").append(patrolCar);
    window.scrollTo(0, 0);
  }
  window.addEventListener("hashchange", () => {
    showEntrance();
    if (!loginScreen.classList.contains("hidden")) document.getElementById("loginUsername").focus();
  });
  showEntrance();
  const passwordInput = document.getElementById("loginPassword");
  const passwordToggle = document.getElementById("loginPasswordToggle");

  // Change how the password looks without changing what the user typed.
  function showPassword(visible) {
    passwordInput.type = visible ? "text" : "password";
    passwordToggle.textContent = visible ? "Hide" : "Show";
    passwordToggle.setAttribute("aria-label", visible ? "Hide password" : "Show password");
  }
  passwordToggle.addEventListener("click", () => showPassword(passwordInput.type === "password"));
  const stationField = document.getElementById("stationField");
  let selectedRole = "admin";
  const defaultStations = ["Central Office", "Station 01", "Station 02", "Station 03", "Station 04"];
  let stations = defaultStations;
  const { online } = window.FleetwiseServer;
  try {
    const saved = JSON.parse(localStorage.getItem("fleetwise-v1") || "{}");
    if (Array.isArray(saved.stations)) stations = saved.stations;
  } catch {}
  const stationSelect = document.getElementById("loginStation");
  stationSelect.replaceChildren(...stations.map((name) => {
    const option = document.createElement("option");
    option.value = name;
    option.textContent = name;
    return option;
  }));
  function loginName(name) {
    if (/^central office$/i.test(name)) return "central";
    const number = name.match(/^station\s*0*(\d+)$/i);
    return number ? "station" + number[1].padStart(2, "0") : name.toLowerCase().replace(/[^a-z0-9]/g, "");
  }

  function chooseRole(role) {
    selectedRole = role;
    showPassword(false);
    document.querySelectorAll("[data-login-role]").forEach((tab) => {
      tab.classList.toggle("active", tab.dataset.loginRole === role);
    });
    stationField.classList.toggle("hidden", online || role !== "station");
    error.textContent = "";
  }

  // Switch the visible form fields when the user picks an account type.
  document.querySelectorAll("[data-login-role]").forEach((tab) => {
    tab.addEventListener("click", () => chooseRole(tab.dataset.loginRole));
  });

  // Fill in a known demo account without making the user type credentials.
  document.querySelectorAll("[data-demo-login]").forEach((button) => {
    button.addEventListener("click", () => {
      const username = button.dataset.demoLogin;
      const isStation = username !== "admin";
      chooseRole(isStation ? "station" : "admin");
      document.getElementById("loginUsername").value = username;
      passwordInput.value = isStation
        ? "station123"
        : "admin123";
      if (isStation) {
        document.getElementById("loginStation").value = "Station 01";
      }
    });
  });

  if (online) {
    document.querySelector(".demo-shortcuts").classList.add("hidden");
    // Stay signed in after a refresh. Wait for app.js, which opens the workspace.
    document.body.style.visibility = "hidden";
    document.addEventListener("DOMContentLoaded", () => {
      window.FleetwiseServer.resume().catch(() => {}).finally(() => { document.body.style.visibility = ""; });
    });
  }

  // Check demo credentials, then ask app.js to reveal the fleet workspace.
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const username = document
      .getElementById("loginUsername")
      .value.trim()
      .toLowerCase();
    const password = passwordInput.value;
    if (online) {
      const button = form.querySelector(".login-submit");
      button.disabled = true;
      error.textContent = "";
      window.FleetwiseServer.login(username, password, selectedRole)
        .then(() => { passwordInput.value = ""; }, (problem) => { error.textContent = problem.status ? problem.message : "The server could not be reached. Try again."; })
        .finally(() => { button.disabled = false; });
      return;
    }
    const accounts = Object.fromEntries(stations.map((name) => [loginName(name), name]));

    if (selectedRole === "admin") {
      if (username !== "admin" || password !== "admin123") {
        error.textContent =
          "Use the Fill admin demo button, or enter admin / admin123.";
        return;
      }
      window.fleetwiseOnLogin("admin", null);
      return;
    }

    const assignedStation = accounts[username];
    const chosenStation = document.getElementById("loginStation").value;
    if (
      !assignedStation ||
      assignedStation !== chosenStation ||
      password !== "station123"
    ) {
      error.textContent =
        "Use the Fill Station 01 demo button, or enter a matching station account and station123.";
      return;
    }
    window.fleetwiseOnLogin("station", assignedStation);
  });
})();
