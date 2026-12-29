import { subtotal } from './totals.mjs'

const find = id => document.getElementById(id)
const quantity = () => Number(localStorage.getItem('kiln:quantity')) || 0

function render() {
  const count = quantity()
  if (find('total')) {
    find('total').textContent = count ? subtotal(count) : 'Your bag is empty.'
    find('clear').disabled = count === 0
  } else {
    find('count').textContent = count
    find('next').replaceChildren()
    if (count > 0) {
      const link = document.createElement('a')
      link.className = 'action'
      link.href = 'bag/'
      link.textContent = 'View bag'
      find('next').append(link)
    }
  }
}

find('add')?.addEventListener('click', () => {
  localStorage.setItem('kiln:quantity', quantity() + 1)
  render()
})
find('clear')?.addEventListener('click', () => {
  localStorage.removeItem('kiln:quantity')
  render()
})
window.addEventListener('pageshow', render)
window.addEventListener('storage', render)
