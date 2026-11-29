const $ = s => document.querySelector(s);
const money = n => '₱' + Number(n).toFixed(2);
let menu = [], cart = {}, category = 'All', adminPin = '', lastOrderCode = '';

function toast(message) {
  const el = $('#toast'); el.textContent = message; el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 2600);
}
async function api(url, options = {}) {
  const response = await fetch(url, { headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}
async function loadMenu() {
  try { menu = await api('/api/menu'); renderFilters(); renderMenu(); }
  catch (e) { $('#menuGrid').innerHTML = `<div class="empty">${e.message} Check your database setup and refresh.</div>`; }
}
function renderFilters() {
  const cats = ['All', ...new Set(menu.map(x => x.category))];
  $('#filters').innerHTML = cats.map(c => `<button class="filter ${category === c ? 'active' : ''}" data-category="${escapeHtml(c)}">${escapeHtml(c)}</button>`).join('');
  $('#filters').querySelectorAll('button').forEach(b => b.onclick = () => { category = b.dataset.category; renderFilters(); renderMenu(); });
}
function renderMenu() {
  const term = $('#searchInput').value.toLowerCase();
  const list = menu.filter(x => (category === 'All' || x.category === category) && (x.name.toLowerCase().includes(term) || x.description.toLowerCase().includes(term)));
  $('#menuGrid').innerHTML = list.length ? list.map(x => `<article class="food-card">
    <div class="food-photo"><img src="${escapeAttr(x.imageUrl)}" alt="${escapeAttr(x.name)}" loading="lazy" onerror="this.src='https://placehold.co/600x400/f2eee5/333?text=BiteHub'"><span class="food-category">${escapeHtml(x.category)}</span></div>
    <div class="food-info"><h3>${escapeHtml(x.name)}</h3><p>${escapeHtml(x.description)}</p><div class="food-bottom"><span class="price">${money(x.price)}</span><button class="add-btn" aria-label="Add ${escapeAttr(x.name)}" data-add="${x.id}">+</button></div></div></article>`).join('') : '<div class="empty">No dishes found. Try another search.</div>';
  $('#menuGrid').querySelectorAll('[data-add]').forEach(b => b.onclick = () => addToCart(Number(b.dataset.add)));
}
function escapeHtml(s='') { return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function escapeAttr(s='') { return escapeHtml(s); }
function addToCart(id) { cart[id] = (cart[id] || 0) + 1; renderCart(); toast('Added to your cart!'); }
function changeQty(id, delta) { cart[id] = (cart[id] || 0) + delta; if (cart[id] <= 0) delete cart[id]; renderCart(); }
function cartLines() { return Object.entries(cart).map(([id, quantity]) => ({ item: menu.find(x => x.id === Number(id)), quantity })).filter(x => x.item); }
function subtotal() { return cartLines().reduce((s, x) => s + x.item.price * x.quantity, 0); }
function renderCart() {
  const lines = cartLines(), count = lines.reduce((s, x) => s + x.quantity, 0);
  $('#cartCount').textContent = count; $('#cartSubtotal').textContent = money(subtotal());
  $('#cartItems').innerHTML = lines.length ? lines.map(({item, quantity}) => `<div class="cart-row"><div><h4>${escapeHtml(item.name)}</h4><small>${money(item.price)} each</small></div><div class="qty"><button data-minus="${item.id}">−</button><b>${quantity}</b><button data-plus="${item.id}">+</button></div></div>`).join('') : '<div class="empty">Your cart is waiting for something delicious.</div>';
  $('#cartItems').querySelectorAll('[data-minus]').forEach(b => b.onclick = () => changeQty(Number(b.dataset.minus), -1));
  $('#cartItems').querySelectorAll('[data-plus]').forEach(b => b.onclick = () => changeQty(Number(b.dataset.plus), 1));
  $('#checkoutTotal').textContent = money(subtotal() + ($('#orderType').value === 'Delivery' ? 30 : 0));
}
function openCart() { $('#cartDrawer').classList.add('open'); $('#cartOverlay').classList.add('show'); }
function closeCart() { $('#cartDrawer').classList.remove('open'); $('#cartOverlay').classList.remove('show'); }
function showModal(id) { $('#' + id).classList.add('show'); }
function closeModal(id) { $('#' + id).classList.remove('show'); }
$('#searchInput').addEventListener('input', renderMenu);
$('#cartOpen').onclick = openCart; $('#cartClose').onclick = closeCart; $('#cartOverlay').onclick = closeCart;
$('#checkoutOpen').onclick = () => { if (!cartLines().length) return toast('Your cart is empty.'); closeCart(); showModal('checkoutModal'); renderCart(); };
$('#orderType').onchange = () => { $('#addressWrap').classList.toggle('hidden', $('#orderType').value !== 'Delivery'); renderCart(); };
document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => closeModal(b.dataset.close));
$('#checkoutForm').onsubmit = async e => {
  e.preventDefault();
  if (!cartLines().length) return toast('Your cart is empty.');
  const form = new FormData(e.target), data = Object.fromEntries(form.entries());
  data.items = cartLines().map(x => ({ id: x.item.id, quantity: x.quantity }));
  const btn = $('#placeOrder'); btn.disabled = true; btn.textContent = 'Placing order...';
  try {
    const result = await api('/api/orders', { method: 'POST', body: JSON.stringify(data) });
    lastOrderCode = result.orderCode; cart = {}; renderCart(); e.target.reset(); $('#addressWrap').classList.add('hidden');
    closeModal('checkoutModal'); $('#successCode').textContent = result.orderCode; $('#successTotal').textContent = money(result.total); showModal('successModal');
  } catch (err) { toast(err.message); }
  finally { btn.disabled = false; btn.innerHTML = 'Place my order <span>→</span>'; }
};
$('#successTrack').onclick = () => { closeModal('successModal'); $('#trackModal').classList.add('show'); $('#trackForm [name=code]').value = lastOrderCode; $('#trackForm').requestSubmit(); };
$('#trackOpen').onclick = () => showModal('trackModal');
$('#trackForm').onsubmit = async e => {
  e.preventDefault(); const code = new FormData(e.target).get('code').trim().toUpperCase();
  $('#trackResult').innerHTML = '<p class="muted">Looking up your order...</p>';
  try {
    const o = await api('/api/orders/' + encodeURIComponent(code));
    $('#trackResult').innerHTML = `<div class="track-card"><span class="status">${escapeHtml(o.status)}</span><h3>${escapeHtml(o.orderCode)}</h3><p>${escapeHtml(o.orderType)} · ${escapeHtml(o.paymentMethod)} · ${new Date(o.createdAt).toLocaleString()}</p><p>${o.items.map(i => `${escapeHtml(i.name)} × ${i.quantity}`).join('<br>')}</p><div class="subtotal"><span>Total</span><b>${money(o.total)}</b></div></div>`;
  } catch (err) { $('#trackResult').innerHTML = `<p class="muted">${escapeHtml(err.message)}</p>`; }
};
$('#adminOpen').onclick = () => showModal('adminModal');
$('#adminLoginBtn').onclick = async () => {
  adminPin = $('#adminPin').value;
  try { await api('/api/admin/orders', { headers: { 'x-admin-pin': adminPin } }); $('#adminLogin').classList.add('hidden'); $('#adminPanel').classList.remove('hidden'); loadAdmin('orders'); }
  catch (e) { toast(e.message); }
};
document.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { document.querySelectorAll('[data-tab]').forEach(x => x.classList.toggle('active', x === b)); loadAdmin(b.dataset.tab); });
async function loadAdmin(tab) {
  const target = $('#adminContent'); target.innerHTML = '<p class="muted">Loading...</p>';
  try {
    if (tab === 'orders') {
      const orders = await api('/api/admin/orders', { headers: { 'x-admin-pin': adminPin } });
      target.innerHTML = orders.length ? orders.map(o => `<div class="admin-order"><div><h4>${escapeHtml(o.orderCode)} · ${escapeHtml(o.customerName)}</h4><p>${escapeHtml(o.phone)} · ${escapeHtml(o.orderType)} · ${o.items.map(i => `${escapeHtml(i.name)} ×${i.quantity}`).join(', ')}</p><p>${money(o.total)} · ${new Date(o.createdAt).toLocaleString()}</p></div><select data-status="${o.id}">${['Pending','Confirmed','Preparing','Ready','Out for delivery','Completed','Cancelled'].map(s => `<option ${s===o.status?'selected':''}>${s}</option>`).join('')}</select></div>`).join('') : '<p class="muted">No orders yet.</p>';
      target.querySelectorAll('[data-status]').forEach(s => s.onchange = async () => { try { await api(`/api/admin/orders/${s.dataset.status}/status`, { method:'PATCH', headers:{'x-admin-pin':adminPin}, body:JSON.stringify({status:s.value}) }); toast('Order status updated.'); } catch(e) { toast(e.message); } });
    } else {
      const items = await api('/api/admin/menu', { headers: { 'x-admin-pin': adminPin } });
      target.innerHTML = `<form id="addMenuForm" class="form-grid"><label>Dish name<input name="name" required></label><label>Category<input name="category" required placeholder="e.g. Rice Meals"></label><label>Price (₱)<input name="price" type="number" min="1" step=".01" required></label><label>Image URL<input name="imageUrl" type="url" required></label><label>Description<input name="description"></label><button class="primary-btn">Add menu item</button></form><table class="admin-table"><thead><tr><th>Dish</th><th>Price</th><th>Availability</th></tr></thead><tbody>${items.map(i=>`<tr><td>${escapeHtml(i.name)}</td><td>${money(i.price)}</td><td><input type="checkbox" data-available="${i.id}" ${i.available?'checked':''}></td></tr>`).join('')}</tbody></table>`;
      $('#addMenuForm').onsubmit = async e => { e.preventDefault(); const d=Object.fromEntries(new FormData(e.target).entries()); try { await api('/api/admin/menu',{method:'POST',headers:{'x-admin-pin':adminPin},body:JSON.stringify(d)}); toast('Menu item added.'); loadAdmin('menu'); loadMenu(); } catch(err){toast(err.message);} };
      target.querySelectorAll('[data-available]').forEach(c=>c.onchange=async()=>{try{await api(`/api/admin/menu/${c.dataset.available}/availability`,{method:'PATCH',headers:{'x-admin-pin':adminPin},body:JSON.stringify({available:c.checked})});toast('Availability updated.');loadMenu();}catch(e){toast(e.message);}});
    }
  } catch (e) { target.innerHTML = `<p class="muted">${escapeHtml(e.message)}</p>`; }
}
loadMenu(); renderCart();
