// Runs inside the original inspector's opaque document. Only the rail's copy turns slides for capture.
function captureSlideDocument(slides, index) {
  const omitted = new Set(slides.filter((_, i) => i !== index))
  const snapshot = document.implementation.createHTMLDocument('')
  let needsLiveFrame = false

  function copy(node) {
    if (node.nodeType !== 1) return node.nodeType === 3 ? snapshot.importNode(node) : null
    if (node.hasAttribute(MARK) || node.matches('script, base, meta[http-equiv], link:not([rel~="stylesheet"])')) return null
    const result = snapshot.importNode(node, false)
    for (const name of result.getAttributeNames()) {
      if (/^on/i.test(name) || name === 'autofocus' || name === 'data-gx-sid') result.removeAttribute(name)
    }
    if (omitted.has(node)) {
      // Retain selectors such as :nth-child and the scroll geometry of a stacked deck.
      if (node.offsetHeight) result.style.setProperty('height', node.offsetHeight + 'px', 'important')
      if (node.offsetWidth) result.style.setProperty('width', node.offsetWidth + 'px', 'important')
      result.style?.setProperty('box-sizing', 'border-box', 'important')
      return result
    }
    if (node.shadowRoot || node.matches('iframe, object, embed, video') ||
        (node.localName.includes('-') && window.customElements?.get(node.localName))) {
      needsLiveFrame = true
      return null
    }
    if (node.matches('canvas') && node.width && node.height) {
      // WebGL back buffers and origin-tainted canvases need the original renderer.
      try {
        if (!node.getContext('2d')) needsLiveFrame = true
        else {
          const scaled = document.createElement('canvas')
          const ratio = Math.min(1, 224 / Math.max(window.innerWidth, 1))
          scaled.width = Math.max(1, Math.ceil(node.width * ratio))
          scaled.height = Math.max(1, Math.ceil(node.height * ratio))
          scaled.getContext('2d').drawImage(node, 0, 0, scaled.width, scaled.height)
          result.style.backgroundImage = 'url("' + scaled.toDataURL() + '")'
          result.style.backgroundSize = '100% 100%'
        }
      } catch { needsLiveFrame = true }
    }
    if (node.matches('style') && node.sheet) {
      try {
        result.textContent = Array.from(node.sheet.cssRules, rule => rule.cssText).join('\n')
        return result
      } catch { /* A restricted stylesheet keeps its original text. */ }
    }
    if (node.scrollLeft || node.scrollTop) result.setAttribute('data-wb-slide-scroll', node.scrollLeft + ',' + node.scrollTop)
    for (const child of node.childNodes) {
      const cloned = copy(child)
      if (cloned) result.appendChild(cloned)
      if (needsLiveFrame) break
    }
    return result
  }

  const root = copy(document.documentElement)
  if (needsLiveFrame || !root) return null
  const head = root.querySelector('head')
  const base = snapshot.createElement('base')
  base.href = document.baseURI
  head.prepend(base)
  const style = snapshot.createElement('style')
  style.textContent = 'html,*{scroll-behavior:auto!important;scrollbar-width:none!important;}::-webkit-scrollbar{display:none!important;}*,*::before,*::after{transition:none!important;animation-duration:.001ms!important;animation-delay:0s!important;animation-iteration-count:1!important;}'
  head.appendChild(style)
  if (window.scrollX || window.scrollY) root.setAttribute('data-wb-slide-scroll', window.scrollX + ',' + window.scrollY)
  return root.outerHTML
}

if (new URLSearchParams(window.location.search).has('wbSlides')) {
  window.addEventListener('message', async event => {
    const msg = event.data
    if (event.source !== window.parent || msg?.type !== 'wb:captureSlide' || msg.version !== VERSION ||
        !Number.isInteger(msg.index) || msg.index < 0 || msg.index >= 500) return
    const index = msg.index
    let html = null
    try {
      await whenSettled()
      let slides = findSlides()
      if (slides[index]) {
        if (currentSlide(slides) !== index) await turnTo(index)
        const deadline = Date.now() + 750
        do {
          await new Promise(resolve => window.setTimeout(resolve, 40))
          slides = findSlides()
        } while (currentSlide(slides) !== index && Date.now() < deadline)
        if (currentSlide(slides) === index) html = captureSlideDocument(slides, index)
      }
    } catch { /* An unsupported surface uses this slide's live sandbox. */ }
    post({ type: 'wb:slideSnapshot', index, html: html && html.length <= 1_000_000 ? html : null })
  })
} else if (new URLSearchParams(window.location.search).has('v')) {
  // Resource timing includes images, CSS imports, fonts and resources created by document scripts.
  const assets = new Map()
  function report(entries) {
    let changed = false
    for (const item of entries) {
      if (assets.size >= 128 || assets.has(item.name)) continue
      if (!item.name.startsWith(new URL('.', window.location.href).href)) continue
      assets.set(item.name, item.initiatorType)
      changed = true
    }
    if (changed) post({ type: 'wb:slideAssets', assets: [...assets] })
  }
  if (typeof PerformanceObserver === 'function') {
    const observer = new PerformanceObserver(list => report(list.getEntries()))
    observer.observe({ entryTypes: ['resource'] })
    report(performance.getEntriesByType('resource'))
  }
}
