import { Component, type CSSProperties, type ReactNode } from "react"
import { createRoot } from "react-dom/client"

import CrystalizedBall, { type CrystalizedBallProps } from "@/components/CrystalizedBall"
import SplitText, { type SplitTextEffect, type SplitTextProps } from "@/components/SplitText"

const ALL_EFFECTS: SplitTextEffect[] = ["rise", "blur", "flip", "pop", "skew", "wave", "fade"]
const VALID_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "p", "span"])
const VALID_EFFECTS = new Set<string>(ALL_EFFECTS)
const VALID_TRIGGERS = new Set(["view", "load", "hover", "click"])
const VALID_SPLIT_TYPES = new Set(["chars", "words", "lines", "words, chars"])
const VALID_HOVER = new Set(["none", "lift", "wave"])
const VALID_BALL_PRESETS = new Set([
  "plasma",
  "aurora",
  "nebula",
  "ember",
  "frost",
  "solar",
  "eclipse",
  "abyss",
])

const SKIP_HEADING_SELECTOR = [
  "[data-no-split]",
  "nav",
  ".base-navbar",
  ".sb-navbar",
  ".sv-ai-drawer",
  ".modal",
  "[aria-hidden='true']",
].join(", ")

const SKIP_TEXT_PARENT_SELECTOR = [
  "[data-split-mounted]",
  "[data-no-split]",
  "svg",
  "i",
  "button",
  ".badge",
  ".highlight",
].join(", ")

class BallErrorBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { hasError: boolean }> {
  state = { hasError: false }

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true }
  }

  render(): ReactNode {
    return this.state.hasError ? this.props.fallback : this.props.children
  }
}

function ensureSplitStyles(): void {
  if (document.getElementById("sv-split-text-styles")) return
  const style = document.createElement("style")
  style.id = "sv-split-text-styles"
  style.textContent = [
    ".split-parent.inline-block { display: inline-block; max-width: 100%; }",
    ".split-parent.whitespace-normal { white-space: normal; }",
    ".split-parent.overflow-hidden { overflow: hidden; }",
    ".split-parent.overflow-visible { overflow: visible; }",
    ".split-parent.cursor-pointer { cursor: pointer; }",
    ".crystalized-ball { position: relative; width: 100%; height: 100%; overflow: hidden; }",
  ].join("\n")
  document.head.appendChild(style)
}

function resolveTrigger(el: HTMLElement, explicit?: string): NonNullable<SplitTextProps["trigger"]> {
  if (explicit && VALID_TRIGGERS.has(explicit)) {
    return explicit as NonNullable<SplitTextProps["trigger"]>
  }
  const rect = el.getBoundingClientRect()
  const inViewport = rect.width > 0 && rect.height > 0 && rect.top < window.innerHeight * 0.92 && rect.bottom > 0
  return inViewport ? "load" : "view"
}

function resolveTextAlign(el: HTMLElement): CSSProperties["textAlign"] {
  const align = window.getComputedStyle(el).textAlign
  if (align === "left" || align === "right" || align === "center" || align === "justify") {
    return align
  }
  return "left"
}

function mountOnTarget(
  target: HTMLElement,
  rawText: string,
  options: {
    tag: SplitTextProps["tag"]
    effect: SplitTextEffect
    trigger: SplitTextProps["trigger"]
    splitType: SplitTextProps["splitType"]
    hoverEffect: SplitTextProps["hoverEffect"]
    delay: number
    duration: number
    textAlign: CSSProperties["textAlign"]
    className: string
  }
): void {
  target.dataset.splitMounted = "true"
  target.setAttribute("aria-label", rawText)
  target.textContent = ""

  createRoot(target).render(
    <SplitText
      text={rawText}
      tag={options.tag}
      effect={options.effect}
      trigger={options.trigger}
      splitType={options.splitType}
      hoverEffect={options.hoverEffect}
      delay={options.delay}
      duration={options.duration}
      rootMargin="-20px"
      threshold={0.05}
      textAlign={options.textAlign}
      className={options.className}
    />
  )
}

function isHeadingVisible(el: HTMLElement): boolean {
  if (el.getClientRects().length === 0) return false
  const style = window.getComputedStyle(el)
  return style.display !== "none" && style.visibility !== "hidden"
}

function collectHeadingTextNodes(heading: HTMLElement): Text[] {
  const nodes: Text[] = []
  const walker = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT)
  let current = walker.nextNode()
  while (current) {
    const textNode = current as Text
    const parentEl = textNode.parentElement
    const trimmed = (textNode.nodeValue || "").trim()
    if (trimmed.length >= 2 && parentEl && !parentEl.closest(SKIP_TEXT_PARENT_SELECTOR)) {
      const parentStyle = window.getComputedStyle(parentEl)
      if (parentStyle.webkitTextFillColor !== "transparent") {
        nodes.push(textNode)
      }
    }
    current = walker.nextNode()
  }
  return nodes
}

function parseFinite(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === "") return fallback
  const n = Number(raw)
  return Number.isFinite(n) ? n : fallback
}

export function mountCrystalizedBalls(root: ParentNode = document): void {
  ensureSplitStyles()
  const targets = root.querySelectorAll<HTMLElement>("[data-crystalized-ball]")
  targets.forEach((el) => {
    if (el.dataset.ballMounted === "true") return
    el.dataset.ballMounted = "true"

    const presetAttr = el.dataset.ballPreset || "plasma"
    const preset = (
      VALID_BALL_PRESETS.has(presetAttr) ? presetAttr : "plasma"
    ) as NonNullable<CrystalizedBallProps["preset"]>

    const color = el.dataset.ballColor || "#a7dbd5"
    const size = parseFinite(el.dataset.ballSize, 0.7)
    const crackle = parseFinite(el.dataset.ballCrackle, 0.85)
    const fill = parseFinite(el.dataset.ballFill, 0.5)
    const interactive = el.dataset.ballInteractive !== "false"
    const hoverStrength = parseFinite(el.dataset.ballHoverStrength, 0.6)
    const strands = parseFinite(el.dataset.ballStrands, 7)
    const sparks = parseFinite(el.dataset.ballSparks, 0.9)
    const depth = parseFinite(el.dataset.ballDepth, 0.85)
    const dustSpeed = parseFinite(el.dataset.ballDustSpeed, 2)
    const themeAttr = el.dataset.ballTheme
    const theme: CrystalizedBallProps["theme"] =
      themeAttr === "light" || themeAttr === "dark"
        ? themeAttr
        : document.body.classList.contains("sv-dark")
          ? "dark"
          : "light"

    const fallbackHtml = el.innerHTML
    el.textContent = ""

    createRoot(el).render(
      <BallErrorBoundary
        fallback={<span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}>{fallbackHtml ? "✨" : "✦"}</span>}
      >
        <CrystalizedBall
          preset={preset}
          color={color}
          theme={theme}
          size={size}
          crackle={crackle}
          fill={fill}
          interactive={interactive}
          hoverStrength={hoverStrength}
          strands={strands}
          sparks={sparks}
          depth={depth}
          dustSpeed={dustSpeed}
          className="crystalized-ball"
          style={{ position: "relative", width: "100%", height: "100%", overflow: "hidden" }}
        />
      </BallErrorBoundary>
    )
  })
}

export function mountSplitTextWidgets(root: ParentNode = document): void {
  ensureSplitStyles()

  // 1. Mount explicit [data-split-text] elements first
  const explicitTargets = root.querySelectorAll<HTMLElement>("[data-split-text]")
  explicitTargets.forEach((el, idx) => {
    if (el.dataset.splitMounted === "true") return
    const rawText = (el.dataset.splitText || el.textContent || "").trim()
    if (!rawText) return

    const tagAttr = el.dataset.splitTag || "span"
    const tag = (VALID_TAGS.has(tagAttr) ? tagAttr : "span") as SplitTextProps["tag"]

    const effectAttr = el.dataset.splitEffect || ALL_EFFECTS[idx % ALL_EFFECTS.length]
    const effect = (VALID_EFFECTS.has(effectAttr) ? effectAttr : "rise") as SplitTextEffect

    const splitTypeAttr = el.dataset.splitType || (rawText.length > 48 ? "words" : "chars")
    const splitType = (
      VALID_SPLIT_TYPES.has(splitTypeAttr) ? splitTypeAttr : "chars"
    ) as SplitTextProps["splitType"]

    const hoverAttr = el.dataset.splitHover || "lift"
    const hoverEffect = (VALID_HOVER.has(hoverAttr) ? hoverAttr : "lift") as SplitTextProps["hoverEffect"]

    const delayNum = Number(el.dataset.splitDelay)
    const durationNum = Number(el.dataset.splitDuration)

    mountOnTarget(el, rawText, {
      tag,
      effect,
      trigger: resolveTrigger(el, el.dataset.splitTrigger),
      splitType,
      hoverEffect,
      delay: Number.isFinite(delayNum) && delayNum > 0 ? delayNum : rawText.length > 40 ? 28 : 38,
      duration: Number.isFinite(durationNum) && durationNum > 0 ? durationNum : 0.75,
      textAlign: resolveTextAlign(el),
      className: el.dataset.splitClass || "",
    })
  })

  // 2. Automatically animate all remaining visible headings (h1-h6) across pages
  const headings = root.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")
  let autoIndex = 0

  headings.forEach((heading) => {
    if (heading.dataset.splitMounted === "true") return
    if (heading.closest(SKIP_HEADING_SELECTOR)) return
    if (!isHeadingVisible(heading)) return

    const textNodes = collectHeadingTextNodes(heading)
    if (textNodes.length === 0) return

    const headingLevel = heading.tagName.toLowerCase()
    const explicitEffect = heading.dataset.splitEffect
    const effect: SplitTextEffect =
      explicitEffect && VALID_EFFECTS.has(explicitEffect)
        ? (explicitEffect as SplitTextEffect)
        : headingLevel === "h1"
          ? "rise"
          : ALL_EFFECTS[(autoIndex + 1) % ALL_EFFECTS.length]

    const hoverEffect: SplitTextProps["hoverEffect"] = headingLevel === "h1" ? "wave" : "lift"
    const trigger = resolveTrigger(heading, heading.dataset.splitTrigger)
    const align = resolveTextAlign(heading)
    autoIndex += 1

    textNodes.forEach((textNode) => {
      const fullValue = textNode.nodeValue || ""
      const trimmed = fullValue.trim()
      if (!trimmed) return

      const hasLeadSpace = /^\s/.test(fullValue)
      const hasTrailSpace = /\s$/.test(fullValue)
      const parentDoc = textNode.ownerDocument || document

      const fragment = parentDoc.createDocumentFragment()
      if (hasLeadSpace) fragment.appendChild(parentDoc.createTextNode(" "))

      const hostSpan = parentDoc.createElement("span")
      hostSpan.className = "sv-auto-split"
      fragment.appendChild(hostSpan)

      if (hasTrailSpace) fragment.appendChild(parentDoc.createTextNode(" "))

      textNode.parentNode?.replaceChild(fragment, textNode)

      const splitType: SplitTextProps["splitType"] = trimmed.length > 42 ? "words" : "chars"
      mountOnTarget(hostSpan, trimmed, {
        tag: "span",
        effect,
        trigger,
        splitType,
        hoverEffect,
        delay: splitType === "words" ? 45 : 30,
        duration: 0.72,
        textAlign: align,
        className: "",
      })
    })
  })
}

export function mountAllWidgets(root: ParentNode = document): void {
  mountSplitTextWidgets(root)
  mountCrystalizedBalls(root)
}

declare global {
  interface Window {
    mountSkillVerseSplitText?: (root?: ParentNode) => void
    mountSkillVerseCrystalBalls?: (root?: ParentNode) => void
  }
}

window.mountSkillVerseSplitText = mountSplitTextWidgets
window.mountSkillVerseCrystalBalls = mountCrystalizedBalls

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => mountAllWidgets())
} else {
  mountAllWidgets()
}
