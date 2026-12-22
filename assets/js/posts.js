(() => {
  const list = document.querySelector('.post-list');
  const posts = Array.from(list.children);
  const category = document.getElementById('postCategory');
  const order = document.getElementById('postOrder');
  const links = document.querySelectorAll('[data-category-filter]');
  const compact = document.getElementById('compactMode');
  const toolbar = document.querySelector('.list-toolbar');

  function setCompact(enabled) {
    list.classList.toggle('compact', enabled);
    compact.textContent = enabled ? '자세히 보기' : '간단히 보기';
  }

  compact.addEventListener('click', () => {
    const enabled = !list.classList.contains('compact');
    setCompact(enabled);
    try { localStorage.setItem('compactPosts', String(enabled)); } catch {}
  });
  try { setCompact(localStorage.getItem('compactPosts') === 'true'); } catch {}

  function update() {
    const params = new URLSearchParams(location.search);
    category.value = params.get('category') || '';
    if (category.selectedIndex < 0) category.selectedIndex = 0;
    order.value = params.get('order') === 'old' ? 'old' : 'new';

    let count = 0;
    for (const post of posts) {
      post.hidden = !!category.value && !post.dataset.categories.split(' ').includes(category.value);
      if (!post.hidden) count++;
    }
    if ((list.dataset.order || 'new') !== order.value) {
      list.replaceChildren(...(order.value === 'old' ? posts.slice().reverse() : posts));
      list.dataset.order = order.value;
    }
    document.getElementById('listTitle').textContent = category.selectedOptions[0].textContent;
    document.getElementById('listCount').textContent = count;
    for (const link of links) {
      const active = link.dataset.categoryFilter === category.value;
      link.classList.toggle('is-active', active);
      link.setAttribute('aria-current', String(active));
    }
  }

  function select(value) {
    const url = new URL(location.href);
    if (value) url.searchParams.set('category', value);
    else url.searchParams.delete('category');
    if (order.value === 'old') url.searchParams.set('order', 'old');
    else url.searchParams.delete('order');
    if (url.href !== location.href) history.pushState(null, '', url);
    update();
    if (toolbar.getBoundingClientRect().top < document.querySelector('.site-header').offsetHeight) {
      toolbar.scrollIntoView();
    }
  }

  for (const link of links) {
    link.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      select(link.dataset.categoryFilter);
    });
  }
  category.addEventListener('change', () => select(category.value));
  order.addEventListener('change', () => select(category.value));
  window.addEventListener('popstate', update);
  document.querySelector('.list-controls').hidden = false;
  category.parentElement.hidden = false;
  update();
})();
