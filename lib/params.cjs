// Generation parameters: presets, sizes, GPU tiers and validation.
// The renderer receives a copy of the presets via IPC, so this file is the source of truth.
//
// The model is Z-Image-Turbo, a distilled model: it is made for about 8 steps and runs without
// classifier-free guidance, so there is no "prompt strength" and no negative prompt to set.

const QUALITY = {
  quick:    { label: "Quick",    steps: 5 },
  balanced: { label: "Balanced", steps: 8 },
  detailed: { label: "Detailed", steps: 12 },
};
const STEPS_MIN = 1, STEPS_MAX = 30;

// All sides are multiples of 16 (VAE factor 8 x patch size 2).
const SIZES = {
  square:      { label: "Square",    width: 1024, height: 1024 },
  portrait:    { label: "Portrait",  width: 832,  height: 1216 },
  landscape:   { label: "Landscape", width: 1216, height: 832 },
  wide:        { label: "Wide",      width: 1344, height: 768 },
  // Smaller sizes for 4 GB cards (until tests on real 4 GB cards show the large ones fit).
  "square-s":   { label: "Square",   width: 768,  height: 768 },
  "portrait-s": { label: "Portrait", width: 640,  height: 896 },
  "wide-s":     { label: "Wide",     width: 1024, height: 576 },
};
const FULL_SIZES = ["square", "portrait", "landscape", "wide"];
const SMALL_SIZES = ["square-s", "portrait-s", "wide-s"];

// Style presets add wording to the prompt; history keeps the original prompt.
const STYLES = {
  none:         { label: "None", suffix: "" },
  photo:        { label: "Photo", suffix: "realistic photograph, natural light, sharp focus, high detail" },
  cinematic:    { label: "Cinematic", suffix: "cinematic film still, dramatic lighting, shallow depth of field, film grain" },
  illustration: { label: "Illustration", suffix: "digital illustration, clean lines, vibrant colors" },
  watercolor:   { label: "Watercolor", suffix: "watercolor painting, soft washes, textured paper" },
  anime:        { label: "Anime", suffix: "anime style illustration, detailed, vivid colors" },
  render3d:     { label: "3D render", suffix: "3D render, soft studio lighting, smooth materials" },
};

const DEFAULTS = { prompt: "", quality: "balanced", size: "square", style: "none", steps: QUALITY.balanced.steps, seed: null };

// Model pack ("tier") by GPU memory, capped by system RAM: with --offload-to-cpu the weights live in
// RAM and move to the GPU while they are used, so the whole pack has to fit in RAM as well.
// These thresholds are first estimates; they are tuned with results from the Z-Image test kit.
const TIER_ORDER = ["low", "medium", "standard", "high"];
const TIER_LABEL = { low: "Lite", medium: "Standard", standard: "Plus", high: "Max" };
function tierFor(vramMb, ramBytes = 16 * 1024 **3) {
  const byVram = vramMb >= 11000 ? "high" : vramMb >= 7600 ? "standard" : vramMb >= 5800 ? "medium" : "low";
  const ramGb = ramBytes / 1024 ** 3;
  const byRam = ramGb >= 14.5 ? "high" : ramGb >= 11.5 ? "standard" : ramGb >= 9.5 ? "medium" : "low";
  return TIER_ORDER[Math.min(TIER_ORDER.indexOf(byVram), TIER_ORDER.indexOf(byRam))];
}

// Starting quality per model pack. On the Lite pack (Q3_K, 4 GB cards) a tester's fox had an extra
// tail at 5 and 8 steps and a clean body at 12, for about 10 s more per picture, so Lite starts on
// Detailed. A choice the user makes is saved and kept.
const DEFAULT_QUALITY = { low: "detailed" };

// `forceTier` is a testing switch (see hardware.cjs): it picks the model pack but never the sizes,
// which always follow the real GPU memory.
function limitsFor(vramMb, ramBytes, forceTier) {
  const small = vramMb < 5800;
  const forced = TIER_ORDER.includes(forceTier);
  const tier = forced ? forceTier : tierFor(vramMb, ramBytes);
  return { tier, tierLabel: TIER_LABEL[tier], forced, sizes: small ? SMALL_SIZES : FULL_SIZES, defaultSize: small ? "square-s" : "square",
    defaultQuality: DEFAULT_QUALITY[tier] || DEFAULTS.quality };
}

class ParamError extends Error {}

// Returns the sanitized request for the engine plus the fields history stores.
function build(input, limits) {
  if (!input || typeof input !== "object") throw new ParamError("Invalid request.");
  const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
  if (!prompt) throw new ParamError("Enter a prompt.");
  if (prompt.length > 1500) throw new ParamError("Prompts can be up to 1,500 characters.");
  const size = SIZES[input.size];
  if (!size) throw new ParamError("Choose a size.");
  if (!limits.sizes.includes(input.size)) throw new ParamError(`${size.label} ${size.width}×${size.height} is too large for this GPU.`);
  const style = STYLES[input.style || "none"];
  if (!style) throw new ParamError("Unknown style.");
  const steps = Number(input.steps);
  if (!Number.isInteger(steps) || steps < STEPS_MIN || steps > STEPS_MAX) throw new ParamError(`Steps must be ${STEPS_MIN}–${STEPS_MAX}.`);
  let seed = null;
  if (input.seed !== null && input.seed !== undefined && input.seed !== "") {
    seed = Number(input.seed);
    if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) throw new ParamError("Seed must be a whole number from 0 to 4294967295.");
  }
  const engine = { prompt: style.suffix ? `${prompt}, ${style.suffix}` : prompt, width: size.width, height: size.height, steps, seed };
  const record = { prompt, quality: input.quality in QUALITY ? input.quality : "custom", size: input.size, style: input.style || "none", steps };
  return { engine, record };
}

module.exports = { QUALITY, SIZES, STYLES, DEFAULTS, STEPS_MIN, STEPS_MAX, FULL_SIZES, SMALL_SIZES, TIER_ORDER, TIER_LABEL, tierFor, limitsFor, build, ParamError };
