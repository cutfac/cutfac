// paint-timing reads this flag once at module load, so it must be set before any app module runs.
try {
  localStorage.setItem("cutfac.timing", "1");
} catch {}
