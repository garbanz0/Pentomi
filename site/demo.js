// The sample has three saved styles. The button keeps the same listener throughout.
const ring = document.querySelector('#ring')
const add = document.querySelector('#add')
const back = document.querySelector('#back')
const next = document.querySelector('#next')
const version = document.querySelector('#version')
const count = document.querySelector('#count')
const names = ['Cream', 'Peach', 'Current']
const last = names.length - 1
const layers = Object.values(PentomiDial.engrave(180, 71, 428, 1024))
ring.append(...layers)
let number = last
let total = 0
let turn

function show(index, position = index) {
  number = Math.max(0, Math.min(index, last))
  const angle = ((turn ? position : number) - last) * PentomiDial.STEP
  layers.forEach((canvas, i) => {
    canvas.style.transform = 'rotate(' + angle * [.1, 1, -.63, .5][i] + 'rad)'
  })
  add.dataset.save = number + 1
  back.disabled = number === 0
  next.disabled = number === last
  version.textContent = (number + 1) + ' of 3 · ' + names[number]
  ring.setAttribute('aria-valuenow', number + 1)
  ring.setAttribute('aria-valuetext', version.textContent)
}

add.onclick = () => { count.textContent = 'Bag (' + ++total + ')' }
back.onclick = () => show(number - 1)
next.onclick = () => show(number + 1)
ring.onkeydown = event => {
  const steps = { ArrowLeft: number - 1, ArrowRight: number + 1,
    ArrowUp: number + 1, ArrowDown: number - 1, Home: 0, End: last }
  if (!Object.hasOwn(steps, event.key)) return
  event.preventDefault()
  show(steps[event.key])
}
ring.onpointerdown = event => {
  if (event.button || turn || !event.isPrimary) return
  const rect = ring.getBoundingClientRect()
  const r = rect.width / 2
  turn = PentomiDial.startTurn(rect.left + r, rect.top + r, r, event.clientX, event.clientY, number, last)
  ring.setPointerCapture(event.pointerId)
  ring.classList.add('drag')
}
ring.onpointermove = event => {
  if (!turn || !ring.hasPointerCapture(event.pointerId)) return
  const { index, position } = turn(event.clientX, event.clientY)
  show(index, position)
}
ring.onlostpointercapture = () => {
  turn = null
  ring.classList.remove('drag')
  show(number)
}
show(last)
