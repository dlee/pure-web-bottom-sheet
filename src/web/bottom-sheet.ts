import { template } from "./bottom-sheet.template";

/**
 * @see https://drafts.csswg.org/scroll-animations/#scrolltimeline-interface
 */
interface ScrollTimeline extends AnimationTimeline {
  readonly source: Element | null;
  readonly axis: string;
}
declare var ScrollTimeline: {
  prototype: ScrollTimeline;
  new ({ source, axis }: { source: Element; axis: string }): ScrollTimeline;
};

/**
 * BottomSheet custom element.
 *
 * @example
 * // Register in TypeScript for proper type checking:
 * declare global {
 *   interface HTMLElementTagNameMap {
 *     "bottom-sheet": BottomSheet;
 *   }
 * }
 */
export class BottomSheet extends HTMLElement {
  static observedAttributes = [
    "nested-scroll-optimization",
    "content-height",
    "mouse-drag",
  ];
  #handleViewportResize = () => {
    this.style.setProperty(
      "--sw-keyboard-height",
      `${window.visualViewport?.offsetTop ?? 0}px`,
    );
  };
  #shadow: ShadowRoot;
  #cleanupIntersectionObserver: (() => void) | null = null;
  #cleanupDismissSwipePredict: (() => void) | null = null;
  #cleanupSheetSizeObserver: (() => void) | null = null;
  #cleanupNestedScrollResizeOptimization: (() => void) | null = null;
  #cleanupMouseDrag: (() => void) | null = null;
  #currentSnapState: {
    snapIndex: number;
    sheetState: SheetState;
    snapTarget: Element;
  } | null = null;

  constructor() {
    super();

    const supportsDeclarative =
      HTMLElement.prototype.hasOwnProperty("attachInternals");
    const internals = supportsDeclarative ? this.attachInternals() : undefined;

    // Use existing declarative shadow root if present, otherwise create one
    let shadow = internals?.shadowRoot;
    if (!shadow) {
      shadow = this.attachShadow({ mode: "open" });
      shadow.innerHTML = template;
    }
    this.#shadow = shadow;

    if (
      !CSS.supports(
        "(animation-timeline: scroll()) and (animation-range: 0% 100%)",
      )
    ) {
      this.addEventListener("scroll", this.#handleScroll);
      this.#handleScroll();
    }
  }

  connectedCallback() {
    this.#setupIntersectionObserver();
    this.#setupDismissSwipePredict();

    window.visualViewport?.addEventListener(
      "resize",
      this.#handleViewportResize,
    );
  }

  /**
   * Imperatively scroll the sheet to a specific snap index.
   *
   * Snap indices match the values reported by `snap-position-change`:
   * - `0` is the collapsed (dismissed) position — only reachable when
   *   `swipe-to-dismiss` is set, otherwise the call is a no-op.
   * - `1..N` map to the slotted `[slot="snap"]` elements in bottom-to-top
   *   order, so `1` is the lowest snap and higher values are more expanded.
   * - Any index at or above the topmost snap collapses to `expandToFull()`.
   *
   * Uses smooth scrolling so the existing scroll-snap-driven animation
   * carries the sheet to the destination.
   */
  expandToSnap(index: number) {
    const snapSlot =
      this.#shadow.querySelector<HTMLSlotElement>('slot[name="snap"]');
    if (!snapSlot) return;

    if (index <= 0) {
      if (!this.hasAttribute("swipe-to-dismiss")) return;
      this.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }

    const assignedSnapPoints = snapSlot.assignedElements().reverse();

    if (index > assignedSnapPoints.length) {
      this.expandToFull();
      return;
    }

    const target = assignedSnapPoints[index - 1];
    if (!(target instanceof HTMLElement)) return;
    // Snap-align lives on the snap div's ::before at top: 1px
    this.scrollTo({ top: target.offsetTop + 1, behavior: "smooth" });
  }

  /**
   * Imperatively scroll the sheet to its fully-expanded snap (the topmost
   * snap point, or the `.sheet` itself if no snap is marked `.top`).
   */
  expandToFull() {
    this.scrollTo({ top: this.scrollHeight, behavior: "smooth" });
  }

  #setupIntersectionObserver() {
    const snapSlot =
      this.#shadow.querySelector<HTMLSlotElement>('slot[name="snap"]');
    const bottomSnapTarget = this.#shadow.querySelector(
      '.sentinel[data-snap="bottom"]',
    );

    if (!snapSlot || !bottomSnapTarget) return;

    const contentHeightTarget = this.#shadow.querySelector(
      '.sentinel[data-snap="content-height"]',
    );

    const intersectingTargets = new Set<Element>();
    let previousSnapTarget: Element | null = null;

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            intersectingTargets.add(entry.target);
          } else {
            intersectingTargets.delete(entry.target);
          }
        });

        // Skip when the root has no dimensions (e.g., inside a closed dialog)
        if (!entries[0]?.rootBounds?.height) {
          return;
        }

        // Pick the intersecting target closest to the snap line (host's top edge).
        // Skip bottom snap target (handled separately for collapsed state detection).
        const currentTarget = Array.from(intersectingTargets)
          .filter((target) => target !== bottomSnapTarget)
          .sort(
            (a, b) =>
              a.getBoundingClientRect().top - b.getBoundingClientRect().top,
          )
          .at(-1);

        if (
          currentTarget === previousSnapTarget &&
          // Never skip the "content-height" target even if it was the previous snap
          // target, because the computed snap index may be different if the content
          // height has changed since the last intersection update.
          currentTarget !== contentHeightTarget
        ) {
          return;
        }

        // No snap target within the bounds -> collapsed if the bottom sentinel has
        // also exited (scrollTop at 0) and swipe-to-dismiss is enabled.
        if (!currentTarget) {
          if (
            intersectingTargets.has(bottomSnapTarget) ||
            this.scrollTop > 1 ||
            !this.hasAttribute("swipe-to-dismiss")
          ) {
            return;
          }
          previousSnapTarget = bottomSnapTarget;
          this.#updateSnapPosition(bottomSnapTarget);
          return;
        }

        previousSnapTarget = currentTarget;
        this.#updateSnapPosition(currentTarget);
      },
      {
        root: this,
        rootMargin: "100% 0px -100% 0px",
      },
    );

    const sentinels = this.#shadow.querySelectorAll(".sentinel");
    Array.from(sentinels).forEach((sentinel) => {
      observer.observe(sentinel);
    });

    let observedSnapPoints = new Set<Element>();
    const observeSnapPoints = () => {
      const snapPoints = new Set(snapSlot.assignedElements());

      // Unobserve elements no longer assigned to the slot
      observedSnapPoints.forEach((el) => {
        if (!snapPoints.has(el)) {
          observer.unobserve(el);
          intersectingTargets.delete(el);
        }
      });

      snapPoints.forEach((el) => observer.observe(el));

      observedSnapPoints = snapPoints;
    };
    snapSlot.addEventListener("slotchange", observeSnapPoints);
    observeSnapPoints();

    this.#cleanupIntersectionObserver = () => {
      snapSlot.removeEventListener("slotchange", observeSnapPoints);
      observer.disconnect();
      this.#cleanupIntersectionObserver = null;
    };
  }

  #updateSnapPosition(newSnapTarget: Element) {
    const snapState = this.#calculateSnapState(newSnapTarget);
    if (!snapState) return;

    const { snapIndex, sheetState } = snapState;

    if (
      this.#currentSnapState?.snapIndex === snapIndex &&
      this.#currentSnapState?.sheetState === sheetState
    ) {
      return;
    }

    this.#currentSnapState = { ...snapState, snapTarget: newSnapTarget };
    this.dataset.sheetState = sheetState;

    this.dispatchEvent(
      new CustomEvent<SnapPositionChangeEventDetail>("snap-position-change", {
        detail: snapState,
        bubbles: true,
        composed: true,
      }),
    );
  }

  #calculateSnapState(
    snapTarget: Element,
  ): { snapIndex: number; sheetState: SheetState } | null {
    if (
      snapTarget instanceof HTMLElement &&
      snapTarget.dataset.snap === "bottom"
    ) {
      return { snapIndex: 0, sheetState: "collapsed" };
    }

    const snapSlot =
      this.#shadow.querySelector<HTMLSlotElement>('slot[name="snap"]');
    if (!snapSlot) return null;

    // Reverse to bottom-to-top order so array index maps to snap index (i + 1)
    const assignedSnapPoints = snapSlot.assignedElements().reverse();

    const hasTopSnapPoint =
      assignedSnapPoints.at(-1)?.classList.contains("top") ?? false;

    const maxExpandedIndex =
      assignedSnapPoints.length + (hasTopSnapPoint ? 0 : 1);

    // When content-height is set, the topmost reachable snap index may be
    // lower than maxExpandedIndex (limited by how tall the content is).
    let topmostReachableIndex = maxExpandedIndex;
    if (this.hasAttribute("content-height")) {
      const maxSheetHeight = Math.min(
        this.offsetHeight,
        this.scrollHeight - this.offsetHeight,
      );
      let minHeightGap = Infinity;

      for (let i = 0; i < assignedSnapPoints.length; i++) {
        const el = assignedSnapPoints[i];
        if (!(el instanceof HTMLElement)) continue;
        // Add 1px to account for the -1px offset in CSS
        const snapOffset = el.offsetTop + 1;
        const heightGap = snapOffset - maxSheetHeight;
        if (heightGap >= 0 && heightGap < minHeightGap) {
          minHeightGap = heightGap;
          topmostReachableIndex = i + 1;
        }
      }

      // When snap target is the content-height sentinel, find the snap index from
      // the current scroll position since the sentinel itself is not a snap point.
      if (
        snapTarget instanceof HTMLElement &&
        snapTarget.dataset.snap === "content-height"
      ) {
        let closestSnapIndex = -1;
        let minScrollGap = Infinity;
        for (let i = 0; i < assignedSnapPoints.length; i++) {
          const el = assignedSnapPoints[i];
          if (!(el instanceof HTMLElement)) continue;
          // Add 1px to account for the -1px offset in CSS
          const snapOffset = el.offsetTop + 1;
          const scrollGap = snapOffset - this.scrollTop;
          if (scrollGap >= 0 && scrollGap < minScrollGap) {
            minScrollGap = scrollGap;
            closestSnapIndex = i + 1;
          }
        }
        if (closestSnapIndex !== -1) {
          return {
            snapIndex: closestSnapIndex,
            sheetState:
              closestSnapIndex >= topmostReachableIndex
                ? "expanded"
                : "partially-expanded",
          };
        }
      }
    }

    // Snapped on one of the snap points assigned to the "snap" slot
    if (snapTarget.matches('[slot="snap"]')) {
      const snapIndex = assignedSnapPoints.indexOf(snapTarget) + 1;
      return {
        snapIndex,
        sheetState:
          snapIndex >= topmostReachableIndex
            ? "expanded"
            : "partially-expanded",
      };
    }

    // Snapped on the .sheet element or the "snap" slot fallback element
    return { snapIndex: maxExpandedIndex, sheetState: "expanded" };
  }

  #handleScroll() {
    this.#shadow
      .querySelector<HTMLElement>(".sheet-wrapper")
      ?.style.setProperty("--sheet-position", `${this.scrollTop}px`);
  }

  #setupNestedScrollResizeOptimization() {
    const wrapper = this.#shadow.querySelector<HTMLElement>(".sheet-wrapper");
    const sheet = this.#shadow.querySelector<HTMLElement>(".sheet");
    const content = this.#shadow.querySelector<HTMLElement>(".sheet-content");

    if (!wrapper || !sheet || !content) {
      return;
    }

    const SCROLL_END_TIMEOUT_MS = 100;
    const supportsScrollAnimations = CSS.supports(
      "scroll-timeline: --sheet-timeline y",
    );
    // Use scrollend event if available to detect end of scrolling
    // (exclude Firefox for now which has inconsistencies with scrollend
    // implementation with scroll chaining from nested scrollable elements)
    const supportScrollEnd =
      "onscrollend" in window && !CSS.supports("-moz-appearance", "none");
    let contentYOffsetStart: number,
      contentYOffsetEnd: number,
      scrollTimeout: number;

    // If CSS scroll-timeline is not supported, we need to manually update
    // the y offset of the sheet content during scrolling
    const updateContentYOffset = () => {
      const t = this.scrollTop / (this.scrollHeight - this.offsetHeight);
      const contentTranslateY =
        (1 - t) * contentYOffsetStart + t * contentYOffsetEnd;
      wrapper.style.setProperty(
        "--sheet-content-offset",
        `${contentTranslateY}px`,
      );
    };

    const cleanupStyleProperties = () => {
      delete this.dataset.scrolling;
      [
        "--sheet-content-offset",
        "--sheet-content-offset-start",
        "--sheet-content-offset-end",
      ].forEach((p) => wrapper.style.removeProperty(p));
    };

    const updateOffsetProperties = () => {
      wrapper.style.setProperty(
        "--sheet-content-offset-start",
        `${contentYOffsetStart}px`,
      );
      wrapper.style.setProperty(
        "--sheet-content-offset-end",
        `${contentYOffsetEnd}px`,
      );
    };

    const handleScrollEnd = () => {
      // Skip during mouse drag because each programmatic scrollTop assignment
      // triggers scrollend, which would clear data-scrolling prematurely.
      if ("mouseDragging" in this.dataset) return;

      const style = getComputedStyle(content);
      const matrix = new DOMMatrixReadOnly(style.transform);
      const yOffset = -matrix.m42;
      cleanupStyleProperties();
      // Pin the sheet height inline so the content scrollTop update below is based
      // on the correct scroll height. Removing [data-scrolling] reactivates the
      // scroll-timeline-driven "expand-sheet-height" animation, which will not
      // produce a current time until the next layout pass, leaving the sheet height
      // (and content scroll height) stale for the scrollTop assignment that follows.
      sheet.style.height = `${(this.scrollTop / (this.scrollHeight - this.offsetHeight)) * 100}%`;
      content.scrollTop = yOffset + content.scrollTop;
      // Clear the temporary inline override now that the scrollTop is set
      sheet.style.height = "";
    };

    const handleScroll = () => {
      if (!("scrolling" in this.dataset)) {
        const contentMaxOffsetHeight =
          wrapper.offsetHeight - (sheet.offsetHeight - content.offsetHeight);
        // Threshold after which resizing sheet content anchors the inner
        // content to the bottom of the scrollport instead of top
        const scrollBottomAnchorThreshold =
          content.scrollHeight - contentMaxOffsetHeight;
        if (Math.floor(content.scrollTop) > scrollBottomAnchorThreshold) {
          const contentScrollBottom =
            content.scrollHeight - content.offsetHeight - content.scrollTop;

          // Size factor based on the current height of the bottom sheet
          const sheetSizeFactor =
            wrapper.offsetHeight / (wrapper.offsetHeight - sheet.offsetHeight);

          contentYOffsetStart =
            -(
              content.scrollHeight +
              (sheet.offsetHeight - content.offsetHeight)
            ) +
            contentScrollBottom * sheetSizeFactor;
          contentYOffsetEnd = -scrollBottomAnchorThreshold;

          // Toggle scrolling state on
          this.dataset.scrolling = "";

          // Readjust sheet content offset range based on current scroll position
          // of the sheet content after the layout change caused by toggling the
          // data-scrolling attribute
          contentYOffsetStart += content.scrollTop;
          contentYOffsetEnd += content.scrollTop;

          updateOffsetProperties();
        } else {
          contentYOffsetStart = 0;
          contentYOffsetEnd = 0;
          updateOffsetProperties();
          this.dataset.scrolling = "";
        }

        if (!supportsScrollAnimations) {
          updateContentYOffset();
        }

        if ("ScrollTimeline" in window) {
          // Needed for Safari 26+ to prevent flash of sheet position when toggling data-scrolling
          // before the scroll timeline is applied by the browser
          const timeline = new ScrollTimeline({
            source: this,
            axis: "y",
          });
          wrapper.style.setProperty(
            "--sheet-timeline-at-scroll-start",
            `${timeline.currentTime}`,
          );
        }
      } else if (!supportsScrollAnimations) {
        updateContentYOffset();
      }
    };

    const handleFallbackScrollEnd = () => {
      window.clearTimeout(scrollTimeout);
      scrollTimeout = window.setTimeout(handleScrollEnd, SCROLL_END_TIMEOUT_MS);
    };

    this.addEventListener("scroll", handleScroll);
    if (supportScrollEnd) {
      this.addEventListener("scrollend", handleScrollEnd);
    } else {
      this.addEventListener("scroll", handleFallbackScrollEnd);
    }

    this.#cleanupNestedScrollResizeOptimization = () => {
      this.removeEventListener("scroll", handleScroll);
      if (supportScrollEnd) {
        this.removeEventListener("scrollend", handleScrollEnd);
      } else {
        this.removeEventListener("scroll", handleFallbackScrollEnd);
        window.clearTimeout(scrollTimeout);
      }

      cleanupStyleProperties();
      this.#cleanupNestedScrollResizeOptimization = null;
    };
  }

  #setupSheetSizeObserver() {
    // Observe sheet size changes to re-dispatch the snap-position-change event
    // in case the height change results in a different snap point being the closest
    // one to the sheet top.
    let previousBlockSize = 0;
    let runningResizeAnim: Animation | null = null;
    const sheet = this.#shadow.querySelector<HTMLElement>(".sheet");

    const resizeObserver = new ResizeObserver((e) => {
      // While our own height animation is running we are mutating the
      // .sheet's inline height every frame; the ResizeObserver re-fires
      // for those mutations and would feed back into starting yet another
      // animation, producing a 60Hz flutter. Ignore notifications during
      // the animation; we resync `previousBlockSize` from the actual
      // layout once it finishes.
      if (runningResizeAnim) return;

      const blockSize = e.at(0)?.contentBoxSize.at(0)?.blockSize ?? 0;
      // A zero block size means the sheet is currently not laid out
      // (display: none, dialog closed, etc). Reset the baseline so the
      // next non-zero observation is treated as a fresh initial mount —
      // otherwise reopening the dialog would animate from the height we
      // last saw before it was hidden, which the user reads as a flicker.
      if (!blockSize) {
        previousBlockSize = 0;
        return;
      }
      if (blockSize === previousBlockSize) return;
      const oldSize = previousBlockSize;
      previousBlockSize = blockSize;

      // Smoothly animate height transitions when content height changes.
      // Skip the very first observation (oldSize === 0) — that's the initial
      // mount, not a content change. Skip when the user is actively
      // scrolling or mouse-dragging, since combining user-driven layout
      // with a height animation would fight the scroll-snap engine. And
      // skip nested-scroll mode entirely: there `.sheet` height is driven
      // by `animation-timeline: scroll()` and is a function of scrollTop,
      // so every snap settles into a new height that the ResizeObserver
      // would otherwise interpret as a content change — yielding a
      // visible "jump back, then animate" after every snap.
      if (
        sheet &&
        oldSize > 0 &&
        !this.hasAttribute("nested-scroll") &&
        !("scrolling" in this.dataset) &&
        !("mouseDragging" in this.dataset) &&
        typeof sheet.animate === "function"
      ) {
        runningResizeAnim = sheet.animate(
          [{ height: `${oldSize}px` }, { height: `${blockSize}px` }],
          {
            duration: 200,
            easing: "cubic-bezier(0.4, 0, 0.2, 1)",
            fill: "backwards",
          },
        );
        const cleanupAnim = () => {
          runningResizeAnim = null;
          // After our inline-height animation ends the .sheet snaps back
          // to its intrinsic content height, which may differ from the
          // value we saw when we kicked the animation off (content may
          // have shifted again, or layout rounding bites). Resync from
          // the actual offsetHeight so the next ResizeObserver tick has
          // an accurate baseline.
          if (sheet) previousBlockSize = sheet.offsetHeight;
        };
        runningResizeAnim.onfinish = cleanupAnim;
        runningResizeAnim.oncancel = cleanupAnim;
      }

      if (this.#currentSnapState) {
        this.#updateSnapPosition(this.#currentSnapState.snapTarget);
      }
    });

    if (sheet) {
      resizeObserver.observe(sheet);
    }

    this.#cleanupSheetSizeObserver = () => {
      runningResizeAnim?.cancel();
      runningResizeAnim = null;
      // Reset baseline so a re-attach observes the next mount as a fresh
      // initial size (oldSize === 0 path) instead of animating from a
      // stale value captured before teardown.
      previousBlockSize = 0;
      resizeObserver.disconnect();
      this.#cleanupSheetSizeObserver = null;
    };
  }

  #setupMouseDrag() {
    const sheet = this.#shadow.querySelector<HTMLElement>(".sheet");
    if (!sheet) return;

    const header = this.#shadow.querySelector<HTMLElement>(".sheet-header");
    const footer = this.#shadow.querySelector<HTMLElement>(".sheet-footer");

    const DRAG_THRESHOLD = 10;

    let startY = 0;
    let startScrollTop = 0;

    const cleanupDrag = () => {
      document.removeEventListener("pointermove", handlePointerMove);
      document.removeEventListener("pointerup", handlePointerUp);
      delete this.dataset.mouseDragging;
    };

    const handlePointerDown = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || e.button !== 0) return;

      const dragMode = this.getAttribute("mouse-drag");
      if (dragMode !== "sheet") {
        const path = e.composedPath();
        const targets = dragMode === "header" ? [header] : [header, footer];
        if (!targets.some((el) => el && path.includes(el))) return;
      }

      startY = e.pageY;
      startScrollTop = this.scrollTop;

      document.addEventListener("pointermove", handlePointerMove);
      document.addEventListener("pointerup", handlePointerUp);
    };

    const handlePointerMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      if (!(e.buttons & 1)) {
        cleanupDrag();
        return;
      }
      const deltaY = e.pageY - startY;
      if (!("mouseDragging" in this.dataset)) {
        if (Math.abs(deltaY) < DRAG_THRESHOLD) return;
        this.dataset.mouseDragging = "";
        sheet.setPointerCapture(e.pointerId);
      }
      this.scrollTop = startScrollTop - deltaY;
    };

    const handlePointerUp = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || e.button !== 0) return;

      const shouldSuppressClick = "mouseDragging" in this.dataset;
      cleanupDrag();

      // Suppress the click that follows a drag. Needed for WebKit where
      // pointer capture alone does not prevent clicks on the original target.
      if (shouldSuppressClick) {
        sheet.addEventListener(
          "click",
          (e) => {
            e.stopPropagation();
            e.preventDefault();
          },
          { capture: true, once: true },
        );
      }
    };

    sheet.addEventListener("pointerdown", handlePointerDown);
    sheet.addEventListener("pointercancel", cleanupDrag);

    this.#cleanupMouseDrag = () => {
      sheet.removeEventListener("pointerdown", handlePointerDown);
      sheet.removeEventListener("pointercancel", cleanupDrag);
      cleanupDrag();
      this.#cleanupMouseDrag = null;
    };
  }

  attributeChangedCallback(
    name: string,
    oldValue: string | null,
    newValue: string | null,
  ) {
    if (oldValue === newValue) return;

    switch (name) {
      case "nested-scroll-optimization":
        if (newValue !== null) {
          if (!this.#cleanupNestedScrollResizeOptimization) {
            // Only setup if not already setup
            this.#setupNestedScrollResizeOptimization();
          }
        } else if (this.#cleanupNestedScrollResizeOptimization) {
          this.#cleanupNestedScrollResizeOptimization();
        }
        break;
      case "content-height":
        if (newValue !== null) {
          if (!this.#cleanupSheetSizeObserver) {
            // Only setup if not already setup
            this.#setupSheetSizeObserver();
          }
        } else if (this.#cleanupSheetSizeObserver) {
          this.#cleanupSheetSizeObserver();
        }
        break;
      case "mouse-drag":
        if (newValue !== null) {
          if (!this.#cleanupMouseDrag) {
            this.#setupMouseDrag();
          }
        } else if (this.#cleanupMouseDrag) {
          this.#cleanupMouseDrag();
        }
        break;
      default:
        console.warn(`Unhandled attribute: ${name}`);
    }
  }

  /**
   * Set up `dismiss-swipe-predict` events. The event fires once per gesture
   * as soon as we know the sheet will land at its dismiss position — a
   * meaningful chunk of time *before* the dialog's `close` event, so
   * consumers can begin transitions (e.g. fade out the underlying scrim,
   * blur the active element) while the sheet is still animating.
   *
   * Native CSS scroll-snap event support (`scrollsnapchanging`) gives us
   * the browser's own prediction of the next snap target. When the sheet
   * is in `swipe-to-dismiss` mode and the predicted target is the
   * shadow-DOM bottom-snap (the dismiss zone), we fire.
   *
   * For browsers that don't yet implement scroll-snap events (notably
   * older iOS Safari and Firefox), fall back to a position threshold:
   * once the sheet has been dragged below half of its lowest user-defined
   * snap point, treat the gesture as committed to dismissing. This is a
   * heuristic, not a guarantee — it can false-positive if the user drags
   * past the threshold and pulls back up — but the real `close` event
   * will only fire if the sheet actually reaches collapsed.
   */
  #setupDismissSwipePredict() {
    let predicted = false;
    const fire = () => {
      if (predicted) return;
      predicted = true;
      this.dispatchEvent(
        new CustomEvent("dismiss-swipe-predict", {
          bubbles: true,
          composed: true,
        }),
      );
    };
    const reset = () => {
      predicted = false;
    };

    if ("onscrollsnapchanging" in this) {
      const handler = (event: Event) => {
        if (!this.hasAttribute("swipe-to-dismiss")) return;
        const target = (event as Event & { snapTargetBlock: Element | null })
          .snapTargetBlock;
        if (
          target instanceof HTMLElement &&
          target.dataset.snap === "bottom"
        ) {
          fire();
        } else if (target) {
          predicted = false;
        }
      };
      this.addEventListener("scrollsnapchanging", handler);
      this.addEventListener("scrollend", reset);
      this.#cleanupDismissSwipePredict = () => {
        this.removeEventListener("scrollsnapchanging", handler);
        this.removeEventListener("scrollend", reset);
        this.#cleanupDismissSwipePredict = null;
      };
      return;
    }

    // Position-threshold fallback
    const handler = () => {
      if (!this.hasAttribute("swipe-to-dismiss")) return;
      const snapSlot =
        this.#shadow.querySelector<HTMLSlotElement>('slot[name="snap"]');
      const assigned = snapSlot?.assignedElements() ?? [];
      // Reversed: index 0 = lowest snap (largest offsetTop, closest to dismiss)
      const lowestSnap = assigned.at(-1);
      if (!(lowestSnap instanceof HTMLElement)) return;
      const lowestOffset = lowestSnap.offsetTop;
      if (lowestOffset <= 0) return;
      if (this.scrollTop < lowestOffset / 2) {
        fire();
      } else if (this.scrollTop >= lowestOffset) {
        predicted = false;
      }
    };
    this.addEventListener("scroll", handler);
    this.addEventListener("scrollend", reset);
    this.#cleanupDismissSwipePredict = () => {
      this.removeEventListener("scroll", handler);
      this.removeEventListener("scrollend", reset);
      this.#cleanupDismissSwipePredict = null;
    };
  }

  disconnectedCallback() {
    this.#cleanupIntersectionObserver?.();
    this.#cleanupDismissSwipePredict?.();
    window.visualViewport?.removeEventListener(
      "resize",
      this.#handleViewportResize,
    );
  }
}

export interface BottomSheetHTMLAttributes {
  /**
   * When set, the bottom sheet maximum height is based on the the height of its
   * contents.
   */
  ["content-height"]?: boolean;
  /**
   * When set, enables scrolling the sheet inner content independently of the sheet.
   */
  ["nested-scroll"]?: boolean;
  /**
   * When set, enables resize optimization for the nested scroll mode to avoid reflows
   * during sheet resizing. Only relevant when `nested-scroll` is also true. Not relevant
   * for `expand-to-scroll` mode since it already avoids reflows.
   */
  ["nested-scroll-optimization"]?: boolean;
  /**
   * When set, content becomes scrollable only after full expansion. Only relevant
   * when `nested-scroll` is also true.
   */
  ["expand-to-scroll"]?: boolean;
  /**
   * When set, allows swiping down to dismiss the bottom sheet when used together
   * with the `bottom-sheet-dialog-manager` or with the Popover API.
   */
  ["swipe-to-dismiss"]?: boolean;
  /**
   * When set, enables dragging the sheet with the mouse to scroll between snap
   * points. Touch input already scrolls natively and is unaffected by this attribute.
   *
   * - No value (boolean): drag from header and footer
   * - `"header"`: drag from header only
   * - `"sheet"`: drag from anywhere in the sheet
   */
  ["mouse-drag"]?: boolean | "header" | "sheet";
}

/**
 * Represents the current state of the bottom sheet.
 * - `collapsed`: Sheet is fully collapsed (closed/minimized)
 * - `partially-expanded`: Sheet is at an intermediate snap point
 * - `expanded`: Sheet is fully expanded to its maximum height
 */
export type SheetState = "collapsed" | "partially-expanded" | "expanded";

/**
 * Detail object for the `snap-position-change` custom event.
 */
export interface SnapPositionChangeEventDetail {
  /** The semantic state of the sheet */
  sheetState: SheetState;
  /**
   * The index of the current snap point (0 = collapsed,
   * higher values = more expanded, with the highest being fully expanded)
   */
  snapIndex: number;
}

export type BottomSheetEvents = {
  "snap-position-change": CustomEvent<SnapPositionChangeEventDetail>;
  /**
   * Fires once per gesture when the sheet's snap position is committed to
   * the dismiss/collapsed state, ahead of the dialog's `close` event.
   * Only dispatched when `swipe-to-dismiss` is set.
   */
  "dismiss-swipe-predict": CustomEvent<void>;
};
