// Generation parameters: defaults, presets, sizes, and validation.
// The renderer imports a copy of the presets via IPC, so this is the source of truth.

const QUALITY = {
  quick:    { label: "Quick",    steps: 15, guidance: 7 },
  balanced: { label: "Balanced", steps: 25, guidance: 7.5 },
  detailed: { label: "Detailed", steps: 40, guidance: 8 },
};

const SIZES = {
  square:    { label: "Square",    width: 512, height: 512 },
  portrait:  { label: "Portrait",  width: 512, height: 640 },
  landscape: { label: "Landscape", width: 640, height: 512 },
  large:     { label: "Large square", width: 768, height: 768 },
  wide:      { label: "Wide",      width: 768, height: 512 },
};

// Style presets add wording to the prompt; the original prompt is what history keeps.
const STYLES = {
  none:         { label: "None", suffix: "", negative: "" },
  photo:        { label: "Photo", suffix: "photograph, natural light, sharp focus, high detail", negative: "illustration, painting, cartoon" },
  cinematic:    { label: "Cinematic", suffix: "cinematic still, dramatic lighting, shallow depth of field, film grain", negative: "flat lighting, cartoon" },
  illustration: { label: "Illustration", suffix: "digital illustration, clean lines, vibrant colors", negative: "photo, blurry" },
  watercolor:   { label: "Watercolor", suffix: "watercolor painting, soft washes, textured paper", negative: "photo, sharp edges" },
  anime:        { label: "Anime", suffix: "anime style, detailed, vivid colors", negative: "photo, realistic" },
  render3d:     { label: "3D render", suffix: "3d render, soft studio lighting, smooth materials", negative: "flat, sketch" },
};

const BASE_NEGATIVE = "blurry, low quality, distorted, deformed, watermark, text";

const DEFAULTS = {
  prompt: "",
  negative: BASE_NEGATIVE,
  quality: "balanced",
  size: "square",
  style: "none",
  steps: QUALITY.balanced.steps,
  guidance: QUALITY.balanced.guidance,
  seed: null,
};

function limitsFor(vramMb) {
  // Keep in step with limits_for() in engine.py.
  return vramMb < 6000
    ? { tier: "low", maxPixels: 512 * 640, maxSide: 640 }
    : { tier: "standard", maxPixels: 768 * 768, maxSide: 768 };
}

function sizeAllowed(size, limits) {
  return size.width * size.height <= limits.maxPixels && Math.max(size.width, size.height) <= limits.maxSide;
}

class ParamError extends Error {}

// Returns the sanitized request for the engine plus the fields history stores.
function build(input, limits) {
  if (!input || typeof input !== "object") throw new ParamError("Invalid request.");
  const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
  if (!prompt) throw new ParamError("Enter a prompt.");
  if (prompt.length > 1500) throw new ParamError("Prompts can be up to 1,500 characters.");
  const negative = typeof input.negative === "string" ? input.negative.slice(0, 1000) : "";
  const size = SIZES[input.size];
  if (!size) throw new ParamError("Choose a size.");
  if (!sizeAllowed(size, limits)) throw new ParamError(`${size.label} is too large for this GPU.`);
  const style = STYLES[input.style || "none"];
  if (!style) throw new ParamError("Unknown style.");
  const steps = Number(input.steps);
  const guidance = Number(input.guidance);
  if (!Number.isInteger(steps) || steps < 1 || steps > 60) throw new ParamError("Steps must be 1–60.");
  if (!(guidance >= 1 && guidance <= 20)) throw new ParamError("Guidance must be 1–20.");
  let seed = null;
  if (input.seed !== null && input.seed !== undefined && input.seed !== "") {
    seed = Number(input.seed);
    if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) throw new ParamError("Seed must be a whole number from 0 to 4294967295.");
  }
  const engine = {
    prompt: style.suffix ? `${prompt}, ${style.suffix}` : prompt,
    negative: [negative.trim(), style.negative].filter(Boolean).join(", "),
    width: size.width, height: size.height, steps, guidance, seed,
  };
  const record = { prompt, negative, quality: input.quality in QUALITY ? input.quality : "custom",
    size: input.size, style: input.style || "none", steps, guidance };
  return { engine, record };
}

module.exports = { QUALITY, SIZES, STYLES, DEFAULTS, BASE_NEGATIVE, limitsFor, sizeAllowed, build, ParamError };
