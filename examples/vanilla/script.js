const count = document.querySelector('#count')

for (const button of document.querySelectorAll('.save')) {
  button.addEventListener('click', () => {
    const saved = button.getAttribute('aria-pressed') !== 'true'
    button.setAttribute('aria-pressed', String(saved))
    button.textContent = saved ? 'Saved' : 'Save'
    count.textContent = document.querySelectorAll('.save[aria-pressed="true"]').length + ' saved'
  })
}
