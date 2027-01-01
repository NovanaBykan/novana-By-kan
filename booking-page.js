const CHECKOUT_SUPABASE_URL = 'https://ddqjsywlekhvgpubvwms.supabase.co';
const CHECKOUT_SUPABASE_KEY = 'sb_publishable_YQykVCBwQUPIaJIpnrmv1w_uWHmE4hb';
const CHECKOUT_LIFF_ID = '2013234477-gK3ZvS3A';
const CHECKOUT_PENDING_KEY = 'novana.pendingBooking';
const CHECKOUT_FORM_DRAFT_KEY = 'novana.checkoutFormDraft';
const CHECKOUT_SLIP_BUCKET = 'payment-slips';
const CHECKOUT_MAX_SLIP_SIZE = 5 * 1024 * 1024;
const CHECKOUT_SLIP_TYPES = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf'
};
const checkoutSupabase = window.supabase?.createClient
  ? window.supabase.createClient(CHECKOUT_SUPABASE_URL, CHECKOUT_SUPABASE_KEY)
  : null;
let checkoutUser = null;
let checkoutLineLinked = false;
let checkoutLiffLoggedIn = false;
let checkoutLiffInClient = false;
let checkoutLiffInitialization = null;
let checkoutLineLoginInProgress = false;
let checkoutSubmissionInProgress = false;
let checkoutSlipPath = '';
let checkoutSlipOwnerId = '';

function openAuthModal(tab = 'login') {
  switchAuthTab(tab);
  document.getElementById('authModal').classList.add('active');
}

function closeModal(modalId) {
  document.getElementById(modalId).classList.remove('active');
}

function switchAuthTab(tab) {
  const isLogin = tab === 'login';
  document.getElementById('tabLogin').classList.toggle('active', isLogin);
  document.getElementById('tabRegister').classList.toggle('active', !isLogin);
  document.getElementById('loginForm').hidden = !isLogin;
  document.getElementById('registerForm').hidden = isLogin;
}

function showTermsError() {
  document.getElementById('termsError').textContent =
    'กรุณาติ๊กยอมรับเงื่อนไขการจองคิวก่อนกดยืนยันนะคะ';
}

function clearTermsError() {
  document.getElementById('termsError').textContent = '';
}

function toggleUnknownBirthTime(isUnknown) {
  const birthTime = document.getElementById('birthTime');
  birthTime.disabled = isUnknown;
  birthTime.required = !isUnknown;
  if (isUnknown) birthTime.value = '';
  document.getElementById('birthTimeLabel').textContent =
    isUnknown ? 'เวลาเกิด' : 'เวลาเกิด *';
}

function getCheckoutUserName(user) {
  return user.user_metadata?.name ||
    user.user_metadata?.full_name ||
    user.user_metadata?.display_name ||
    user.email ||
    'สมาชิก';
}

function updateCheckoutAuthState() {
  const status = document.getElementById('checkoutMemberStatus');
  const loginButton = document.getElementById('checkoutLoginButton');
  const lineLinkButton = document.getElementById('checkoutLineLinkButton');
  const nameInput = document.getElementById('customerName');
  if (!checkoutUser) {
    status.textContent = 'เข้าสู่ระบบก่อนยืนยันการจอง เพื่อรับเลขคิวและติดตามสถานะค่ะ';
    loginButton.hidden = false;
    lineLinkButton.hidden = true;
    nameInput.readOnly = false;
    setCheckoutLineStatus();
    return;
  }

  if (checkoutSlipOwnerId && checkoutSlipOwnerId !== checkoutUser.id) {
    checkoutSlipPath = '';
    checkoutSlipOwnerId = '';
    document.getElementById('paymentSlip').required = true;
    document.getElementById('paymentSlipStatus').textContent =
      'บัญชีผู้ใช้เปลี่ยนแล้ว กรุณาแนบสลิปอีกครั้งค่ะ';
  }

  const metadata = checkoutUser.user_metadata || {};
  const name = getCheckoutUserName(checkoutUser);
  status.textContent = `กำลังจองคิวในชื่อ: คุณ${name}${checkoutLineLinked ? ' • เชื่อม LINE แล้ว' : ''}`;
  loginButton.hidden = true;
  lineLinkButton.hidden = checkoutLineLinked;
  nameInput.value = name;
  nameInput.readOnly = true;
  if (!document.getElementById('birthDate').value) {
    document.getElementById('birthDate').value = metadata.birthdate || '';
  }
  if (!document.getElementById('birthTime').value) {
    document.getElementById('birthTime').value = metadata.birthtime || '';
  }
  if (!document.getElementById('gender').value) {
    document.getElementById('gender').value = metadata.gender || '';
  }
  const unknownTime = !metadata.birthtime &&
    !document.getElementById('birthTime').value;
  document.getElementById('unknownBirthTime').checked = unknownTime;
  toggleUnknownBirthTime(unknownTime);
  setCheckoutLineStatus();
}

function setCheckoutLineStatus(message = '') {
  const status = document.getElementById('bookingLineStatus');
  const button = document.getElementById('bookingSubmitButton');
  if (!status || !button) return;
  if (checkoutSubmissionInProgress) {
    button.disabled = true;
    button.textContent = 'กำลังบันทึกการจอง...';
  } else {
    button.disabled = false;
    button.textContent = checkoutLineLinked
      ? 'ยืนยันการจองคิว →'
      : checkoutLiffLoggedIn || checkoutLiffInClient
        ? 'เชื่อม LINE และยืนยันการจอง →'
        : 'ยืนยันการจองคิว →';
  }
  status.textContent = message || (
    !checkoutUser
      ? 'เข้าสู่ระบบก่อน แล้วจึงยืนยันการจองค่ะ'
      : checkoutLineLinked
        ? 'เชื่อม LINE แล้ว พร้อมรับรายละเอียดคิวทางแชตค่ะ'
        : 'ยังไม่ได้เชื่อม LINE สามารถจองต่อได้ และจะมีตัวเลือกเชื่อม LINE เมื่อพร้อมค่ะ'
  );
}

function setLineLoginStatus(message) {
  document.getElementById('lineLoginStatus').textContent = message;
}

function updateLineLoginButtons() {
  ['loginLineSignInButton', 'registerLineSignInButton'].forEach(id => {
    const button = document.getElementById(id);
    if (!button) return;
    button.disabled = checkoutLineLoginInProgress;
    if (checkoutLineLoginInProgress) {
      button.textContent = 'กำลังเข้าสู่ระบบด้วย LINE...';
      return;
    }
    const label = id === 'loginLineSignInButton'
      ? 'เข้าสู่ระบบด้วย LINE'
      : 'สมัครสมาชิกด้วย LINE';
    const mark = document.createElement('span');
    mark.className = 'line-login-mark';
    mark.textContent = 'LINE';
    mark.setAttribute('aria-hidden', 'true');
    button.replaceChildren(mark, document.createTextNode(label));
  });
}

function getCheckoutSupabase() {
  if (!checkoutSupabase) {
    const message = window.supabase?.createClient
      ? 'ระบบสมาชิกยังไม่พร้อม กรุณาลองใหม่ภายหลังค่ะ'
      : 'โหลดระบบสมาชิกไม่สำเร็จ กรุณาตรวจสอบการเชื่อมต่ออินเทอร์เน็ตค่ะ';
    alert(message);
    return null;
  }
  return checkoutSupabase;
}

async function initializeCheckoutLiff() {
  if (!CHECKOUT_LIFF_ID || !window.liff) {
    throw new Error('LINE LIFF is not available');
  }
  if (!checkoutLiffInitialization) {
    checkoutLiffInitialization = window.liff.init({ liffId: CHECKOUT_LIFF_ID })
      .catch(error => {
        checkoutLiffInitialization = null;
        throw error;
      });
  }
  await checkoutLiffInitialization;
  checkoutLiffLoggedIn = window.liff.isLoggedIn();
  checkoutLiffInClient = typeof window.liff.isInClient === 'function' &&
    window.liff.isInClient();
  setCheckoutLineStatus();
  return checkoutLiffLoggedIn;
}

async function refreshCheckoutLiff() {
  try {
    await initializeCheckoutLiff();
    return true;
  } catch (error) {
    checkoutLiffLoggedIn = false;
    checkoutLiffInClient = false;
    setCheckoutLineStatus();
    console.warn('LIFF is unavailable in this browser session:', error);
    return false;
  }
}

async function refreshCheckoutLineLink() {
  if (!checkoutUser || !checkoutSupabase) return;
  const { data, error } = await checkoutSupabase.functions.invoke('line-webhook', {
    body: { action: 'line-link-status' }
  });
  if (error) {
    console.error('Could not load LINE link status:', error);
    setCheckoutLineStatus('ตรวจสอบสถานะการเชื่อม LINE ไม่สำเร็จค่ะ');
    return;
  }
  checkoutLineLinked = Boolean(data?.linked);
  updateCheckoutAuthState();
}

function saveCheckoutFormDraft() {
  const draft = {
    createdAt: Date.now(),
    customerName: document.getElementById('customerName').value,
    birthDate: document.getElementById('birthDate').value,
    gender: document.getElementById('gender').value,
    birthTime: document.getElementById('birthTime').value,
    unknownBirthTime: document.getElementById('unknownBirthTime').checked,
    note: document.getElementById('note').value,
    queueType: calculateTotals().queueType,
    termsAccepted: document.getElementById('termsAccepted').checked
  };
  try {
    sessionStorage.setItem(CHECKOUT_FORM_DRAFT_KEY, JSON.stringify(draft));
    return true;
  } catch (error) {
    console.error('Could not save the checkout form draft:', error);
    alert('บันทึกข้อมูลชั่วคราวไม่สำเร็จ กรุณาลองอีกครั้งค่ะ');
    return false;
  }
}

function restoreCheckoutFormDraft() {
  let serialized;
  try {
    serialized = sessionStorage.getItem(CHECKOUT_FORM_DRAFT_KEY);
  } catch (error) {
    console.error('Could not read the checkout form draft:', error);
    return;
  }
  if (!serialized) return;

  try {
    const draft = JSON.parse(serialized);
    if (!draft || !Number.isFinite(draft.createdAt) ||
        Date.now() - draft.createdAt > 15 * 60 * 1000 ||
        draft.createdAt > Date.now() + 60 * 1000) {
      throw new TypeError('Checkout form draft has expired or is invalid');
    }
    document.getElementById('birthDate').value = draft.birthDate || '';
    document.getElementById('gender').value = draft.gender || '';
    document.getElementById('birthTime').value = draft.birthTime || '';
    document.getElementById('note').value = draft.note || '';
    document.getElementById('termsAccepted').checked = draft.termsAccepted === true;
    const queueType = draft.queueType === 'urgent' ? 'urgent' : 'normal';
    document.querySelector(`input[name="queueType"][value="${queueType}"]`).checked = true;
    if (typeof draft.customerName === 'string' && !checkoutUser) {
      document.getElementById('customerName').value = draft.customerName;
    }
    document.getElementById('unknownBirthTime').checked =
      draft.unknownBirthTime === true;
    toggleUnknownBirthTime(draft.unknownBirthTime === true);
    renderCart();
    document.getElementById('paymentSlipStatus').textContent =
      'กลับจากการเข้าสู่ระบบแล้ว กรุณาแนบสลิปอีกครั้งนะคะ';
    sessionStorage.removeItem(CHECKOUT_FORM_DRAFT_KEY);
  } catch (error) {
    console.error('Could not restore the checkout form draft:', error);
    sessionStorage.removeItem(CHECKOUT_FORM_DRAFT_KEY);
  }
}

function clearLineLoginReturnMarker() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has('line_login')) return;
  url.searchParams.delete('line_login');
  window.history.replaceState(window.history.state, '', url);
}

async function handleLineSignIn({ fromRedirect = false } = {}) {
  if (checkoutLineLoginInProgress) return;
  const client = getCheckoutSupabase();
  if (!client) return;
  checkoutLineLoginInProgress = true;
  updateLineLoginButtons();
  let redirecting = false;
  try {
    if (!await refreshCheckoutLiff()) {
      throw new Error('ไม่สามารถเชื่อมต่อ LINE LIFF ได้ กรุณาลองใหม่ค่ะ');
    }
    if (!window.liff.isLoggedIn()) {
      if (fromRedirect) {
        clearLineLoginReturnMarker();
        setLineLoginStatus('ยังเข้าสู่ระบบ LINE ไม่สำเร็จ กรุณากดปุ่ม LINE เพื่อลองอีกครั้งค่ะ');
        openAuthModal('login');
        return;
      }
      if (!saveCheckoutFormDraft()) return;
      const redirectUrl = new URL(window.location.href);
      redirectUrl.searchParams.set('line_login', '1');
      window.liff.login({ redirectUri: redirectUrl.toString() });
      redirecting = true;
      return;
    }

    const friendship = await window.liff.getFriendship();
    if (!friendship.friendFlag) {
      await window.liff.requestFriendship();
      const updatedFriendship = await window.liff.getFriendship();
      if (!updatedFriendship.friendFlag) {
        throw new Error('กรุณาเพิ่ม LINE Official Account ของร้านเป็นเพื่อนก่อนค่ะ');
      }
    }
    const idToken = window.liff.getIDToken();
    if (!idToken) throw new Error('ยืนยันบัญชี LINE ไม่สำเร็จ กรุณาลองใหม่ค่ะ');
    const { data: loginData, error: loginError } =
      await client.functions.invoke('line-webhook', {
        body: { action: 'line-login', idToken }
      });
    if (loginError) throw new Error(loginError.message);
    if (typeof loginData?.tokenHash !== 'string') {
      throw new Error('ไม่ได้รับข้อมูลยืนยันการเข้าสู่ระบบจากระบบสมาชิก');
    }
    const { data, error } = await client.auth.verifyOtp({
      token_hash: loginData.tokenHash,
      type: loginData.verificationType || 'magiclink'
    });
    if (error) throw error;
    if (!data.user) throw new Error('ไม่พบข้อมูลสมาชิกหลังเข้าสู่ระบบ');

    checkoutUser = data.user;
    checkoutLineLinked = true;
    clearLineLoginReturnMarker();
    closeModal('authModal');
    updateCheckoutAuthState();
    await refreshCheckoutLineLink();
    restoreCheckoutFormDraft();
    setLineLoginStatus('');
  } catch (error) {
    console.error('LINE sign-in failed:', error);
    setLineLoginStatus(`เข้าสู่ระบบด้วย LINE ไม่สำเร็จ: ${error.message || 'กรุณาลองใหม่ค่ะ'}`);
    openAuthModal('login');
  } finally {
    if (!redirecting) {
      checkoutLineLoginInProgress = false;
      updateLineLoginButtons();
    }
  }
}

async function handleCheckoutLineLoginEntry() {
  const isReturn = new URL(window.location.href).searchParams.get('line_login') === '1';
  const isLineBrowser = checkoutLiffInClient || /Line\//i.test(navigator.userAgent);
  if (!checkoutUser && (isReturn || isLineBrowser)) {
    await handleLineSignIn({ fromRedirect: isReturn });
  } else if (checkoutUser && isReturn) {
    clearLineLoginReturnMarker();
  }
}

async function handleLogin(event) {
  event.preventDefault();
  const client = getCheckoutSupabase();
  if (!client) return;
  const email = document.getElementById('loginEmail').value.trim().toLowerCase();
  const password = document.getElementById('loginPassword').value;
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error) {
    alert(`เข้าสู่ระบบไม่สำเร็จ: ${error.message}`);
    return;
  }
  checkoutUser = data.user;
  closeModal('authModal');
  updateCheckoutAuthState();
  await refreshCheckoutLineLink();
  if (!checkoutLineLinked && checkoutLiffLoggedIn) {
    await linkCheckoutLineAccount();
  }
  restoreCheckoutFormDraft();
}

function initializeCheckoutPaymentControls() {
  const qrImage = document.getElementById('paymentQrImage');
  const paymentSlipInput = document.getElementById('paymentSlip');
  qrImage.addEventListener('error', () => {
    qrImage.hidden = true;
    document.getElementById('paymentQrFallback').hidden = false;
  }, { once: true });
  if (qrImage.complete && qrImage.naturalWidth === 0) {
    qrImage.hidden = true;
    document.getElementById('paymentQrFallback').hidden = false;
  }
  document.getElementById('copyAccountButton').addEventListener('click', () =>
    copyPaymentDetail('1001452335', 'copyAccountStatus', 'คัดลอกเลขบัญชีแล้ว')
  );
  document.getElementById('copyWalletButton').addEventListener('click', () =>
    copyPaymentDetail('0821567230', 'copyWalletStatus', 'คัดลอกเบอร์ TrueMoney แล้ว')
  );
  paymentSlipInput.addEventListener('change', () => {
    checkoutSlipPath = '';
    checkoutSlipOwnerId = '';
    paymentSlipInput.required = true;
    document.getElementById('paymentSlipStatus').textContent =
      paymentSlipInput.files?.length ? 'พร้อมอัปโหลดเมื่อกดยืนยันการจองค่ะ' : '';
  });
}

async function copyPaymentDetail(value, statusId, successMessage) {
  const status = document.getElementById(statusId);
  try {
    if (navigator.clipboard?.writeText && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
    } else {
      const temporaryInput = document.createElement('textarea');
      temporaryInput.value = value;
      temporaryInput.setAttribute('readonly', '');
      temporaryInput.style.position = 'fixed';
      temporaryInput.style.opacity = '0';
      document.body.appendChild(temporaryInput);
      temporaryInput.select();
      let copied = false;
      try {
        copied = document.execCommand('copy');
      } finally {
        temporaryInput.remove();
      }
      if (!copied) throw new Error('เบราว์เซอร์ไม่อนุญาตให้คัดลอกข้อมูล');
    }
    status.textContent = successMessage;
  } catch (error) {
    console.error('Could not copy the payment detail:', error);
    status.textContent = 'คัดลอกไม่สำเร็จ กรุณาคัดลอกข้อมูลด้วยตนเองค่ะ';
  }
}

async function uploadCheckoutSlip() {
  if (!checkoutUser) throw new Error('กรุณาเข้าสู่ระบบก่อนแนบสลิปค่ะ');
  if (checkoutSlipPath && checkoutSlipOwnerId === checkoutUser.id) {
    return checkoutSlipPath;
  }
  const file = document.getElementById('paymentSlip').files?.[0];
  if (!file) throw new Error('กรุณาแนบสลิปการโอนเงินก่อนยืนยันการจองค่ะ');
  const extension = CHECKOUT_SLIP_TYPES[file.type];
  if (!extension) throw new Error('ไฟล์สลิปต้องเป็น JPG, PNG, WebP หรือ PDF ค่ะ');
  if (file.size <= 0 || file.size > CHECKOUT_MAX_SLIP_SIZE) {
    throw new Error('ไฟล์สลิปต้องมีขนาดไม่เกิน 5 MB ค่ะ');
  }
  const client = getCheckoutSupabase();
  if (!client) throw new Error('ระบบจัดเก็บสลิปยังไม่พร้อม กรุณาลองใหม่ภายหลังค่ะ');
  const path = `${checkoutUser.id}/${crypto.randomUUID()}.${extension}`;
  const status = document.getElementById('paymentSlipStatus');
  status.textContent = 'กำลังอัปโหลดสลิปอย่างปลอดภัย...';
  const { error } = await client.storage
    .from(CHECKOUT_SLIP_BUCKET)
    .upload(path, file, {
      cacheControl: '3600',
      contentType: file.type,
      upsert: false
    });
  if (error) {
    status.textContent = 'อัปโหลดสลิปไม่สำเร็จ กรุณาลองอีกครั้งค่ะ';
    throw new Error(`อัปโหลดสลิปไม่สำเร็จ: ${error.message}`);
  }
  checkoutSlipPath = path;
  checkoutSlipOwnerId = checkoutUser.id;
  document.getElementById('paymentSlip').required = false;
  status.textContent = 'แนบสลิปเรียบร้อยแล้วค่ะ';
  return path;
}

function savePendingCheckoutBooking() {
  const draft = {
    userId: checkoutUser.id,
    createdAt: Date.now(),
    cartItems,
    customerName: document.getElementById('customerName').value,
    birthDate: document.getElementById('birthDate').value,
    gender: document.getElementById('gender').value,
    birthTime: document.getElementById('birthTime').value,
    unknownBirthTime: document.getElementById('unknownBirthTime').checked,
    note: document.getElementById('note').value,
    queueType: calculateTotals().queueType,
    termsAccepted: document.getElementById('termsAccepted').checked,
    paymentSlipPath: checkoutSlipPath
  };
  try {
    sessionStorage.setItem(CHECKOUT_PENDING_KEY, JSON.stringify(draft));
    return true;
  } catch (error) {
    console.error('Could not save the pending checkout booking:', error);
    alert('บันทึกข้อมูลชั่วคราวไม่สำเร็จ กรุณาลองกดจองอีกครั้งค่ะ');
    return false;
  }
}

function clearPendingCheckoutBooking() {
  try {
    sessionStorage.removeItem(CHECKOUT_PENDING_KEY);
  } catch (error) {
    console.error('Could not clear the pending checkout booking:', error);
  }
}

async function linkCheckoutLineAccount({ submitAfterLink = false } = {}) {
  if (!checkoutUser) return 'failed';
  if (!window.liff || !CHECKOUT_LIFF_ID) {
    setCheckoutLineStatus('ยังไม่สามารถเชื่อม LINE ได้ แต่สามารถจองผ่านเว็บไซต์ต่อได้ค่ะ');
    return 'failed';
  }
  try {
    await initializeCheckoutLiff();
    if (!window.liff.isLoggedIn()) {
      if (submitAfterLink && !savePendingCheckoutBooking()) return 'failed';
      if (!submitAfterLink && !saveCheckoutFormDraft()) return 'failed';
      window.liff.login({ redirectUri: window.location.href });
      return 'redirecting';
    }
    const friendship = await window.liff.getFriendship();
    if (!friendship.friendFlag) {
      await window.liff.requestFriendship();
      const updatedFriendship = await window.liff.getFriendship();
      if (!updatedFriendship.friendFlag) {
        throw new Error('กรุณาเพิ่ม LINE Official Account ของร้านเป็นเพื่อนก่อนค่ะ');
      }
    }
    const idToken = window.liff.getIDToken();
    if (!idToken) throw new Error('ยืนยันบัญชี LINE ไม่สำเร็จ กรุณาเปิด LIFF จาก LINE แล้วลองใหม่ค่ะ');
    const { error } = await checkoutSupabase.functions.invoke('line-webhook', {
      body: { action: 'link-line', idToken }
    });
    if (error) throw new Error(error.message);
    checkoutLineLinked = true;
    updateCheckoutAuthState();
    if (submitAfterLink) clearPendingCheckoutBooking();
    else alert('เชื่อม LINE สำเร็จค่ะ');
    return 'linked';
  } catch (error) {
    console.error('LINE account linking failed:', error);
    setCheckoutLineStatus(`เชื่อม LINE ไม่สำเร็จ: ${error.message || 'กรุณาลองใหม่ค่ะ'}`);
    return 'failed';
  }
}

async function submitBooking(event) {
  event.preventDefault();
  if (checkoutSubmissionInProgress) return;
  document.getElementById('checkoutError').textContent = '';
  if (!cartItems.length) {
    document.getElementById('checkoutError').textContent =
      'กรุณาเลือกแพ็กเกจลงตะกร้าก่อนยืนยันการจองนะคะ';
    return;
  }
  if (!storageAvailable) {
    document.getElementById('checkoutError').textContent =
      'ยังบันทึกตะกร้าไม่ได้ กรุณาแก้ไขพื้นที่จัดเก็บแล้วลองอีกครั้งค่ะ';
    return;
  }
  if (!document.getElementById('termsAccepted').checked) {
    showTermsError();
    document.getElementById('termsAccepted').focus();
    return;
  }
  if (!checkoutUser) {
    openAuthModal('login');
    setLineLoginStatus('เข้าสู่ระบบก่อน แล้วกลับมายืนยันการจองได้เลยค่ะ');
    return;
  }

  checkoutSubmissionInProgress = true;
  setCheckoutLineStatus();
  try {
    await uploadCheckoutSlip();
    if (!checkoutLineLinked) {
      await refreshCheckoutLiff();
      if (checkoutLiffLoggedIn || checkoutLiffInClient) {
        const result = await linkCheckoutLineAccount({ submitAfterLink: true });
        if (result === 'redirecting') return;
      }
    }
    clearPendingCheckoutBooking();
    await saveCheckoutBooking();
  } catch (error) {
    console.error('Booking submission failed:', error);
    alert(`ยืนยันการจองไม่สำเร็จ: ${error.message || 'กรุณาลองอีกครั้งค่ะ'}`);
  } finally {
    checkoutSubmissionInProgress = false;
    setCheckoutLineStatus();
  }
}

async function saveCheckoutBooking() {
  if (!checkoutUser || !cartItems.length) {
    throw new Error('กรุณาเข้าสู่ระบบและเลือกแพ็กเกจที่ต้องการค่ะ');
  }
  const client = getCheckoutSupabase();
  if (!client) return;
  const totals = calculateTotals();
  const name = getCheckoutUserName(checkoutUser);
  const birthTime = document.getElementById('unknownBirthTime').checked
    ? null
    : document.getElementById('birthTime').value;
  const paymentSlipPath = await uploadCheckoutSlip();
  const packages = [
    ...cartItems.map(item =>
      `${item.name} - ${formatCurrency(item.unitPrice)} × ${item.quantity} = ${formatCurrency(item.unitPrice * item.quantity)}`
    ),
    `ประเภทคิว: ${totals.queueType === 'urgent' ? 'คิวด่วน' : 'คิวปกติ'}`,
    ...(totals.urgentFee > 0
      ? [`ค่าคิวด่วน (+50%): ${formatCurrency(totals.urgentFee)}`]
      : []),
    `ยอดรวมทั้งหมด: ${formatCurrency(totals.total)}`
  ].join('\n');

  const { data: booking, error } = await client.from('bookings').insert({
    user_id: checkoutUser.id,
    customer_name: name,
    birth_date: document.getElementById('birthDate').value,
    birth_time: birthTime,
    gender: document.getElementById('gender').value,
    queue_type: totals.queueType,
    packages,
    payment_slip_path: paymentSlipPath,
    note: document.getElementById('note').value || '-'
  }).select('id, queue_number, queue_status, queue_type').single();

  if (error) throw new Error(`บันทึกการจองไม่สำเร็จ: ${error.message}`);

  checkoutSlipPath = '';
  checkoutSlipOwnerId = '';
  document.getElementById('paymentSlip').value = '';
  document.getElementById('paymentSlip').required = true;
  document.getElementById('paymentSlipStatus').textContent = 'บันทึกสลิปพร้อมการจองแล้วค่ะ';
  document.getElementById('termsAccepted').checked = false;
  document.getElementById('bookingSuccessMessage').textContent =
    `จองคิวสำเร็จ เลขคิว ${booking.queue_number} กดปุ่มเพื่อเปิดแชท LINE OA และส่งเลขคิวให้แอดมิน`;
  document.getElementById('bookingQueueChatLink').href =
    `https://line.me/R/oaMessage/@kandudong/?${encodeURIComponent(`ส่งเลขคิว ${booking.queue_number}`)}`;
  document.getElementById('bookingSuccessActions').hidden = false;

  cartItems = [];
  saveCart();
  renderCart();
  try {
    localStorage.removeItem(checkoutDraftStorageKey);
  } catch (error) {
    console.error('Could not clear the checkout draft:', error);
  }

  const { data: notification, error: notificationError } =
    await client.functions.invoke('line-webhook', {
      body: { bookingId: booking.id }
    });
  if (notificationError) {
    alert(
      `บันทึกการจองสำเร็จค่ะ เลขคิว ${booking.queue_number} ` +
      `แต่ส่งการแจ้งเตือนไม่สำเร็จ: ${notificationError.message}\n` +
      'ไม่ต้องจองซ้ำ กรุณาตรวจสอบประวัติการจองและส่งรายละเอียดอีกครั้งค่ะ'
    );
    return;
  }
  if (notification?.customerNotified) {
    alert(
      `จองคิวสำเร็จค่ะ เลขคิว ${booking.queue_number} ` +
      `• ${totals.queueType === 'urgent' ? 'คิวด่วน' : 'คิวปกติ'} ` +
      '• แจ้งแอดมินทาง Discord และส่งรายละเอียดให้ลูกค้าทาง LINE แล้ว'
    );
  } else if (notification?.customerNotificationStatus === 'quota_exceeded') {
    alert(
      `บันทึกการจองสำเร็จค่ะ เลขคิว ${booking.queue_number} และแจ้งแอดมินทาง Discord แล้ว ` +
      'แต่โควต้า LINE OA เต็ม จึงยังส่งข้อความยืนยันให้ลูกค้าไม่ได้ กรุณาลองส่งอีกครั้งภายหลังค่ะ'
    );
  } else if (notification?.linkRequired) {
    alert(
      `บันทึกการจองสำเร็จค่ะ เลขคิว ${booking.queue_number} และแจ้งแอดมินทาง Discord แล้ว ` +
      'แต่ยังส่งข้อความยืนยันให้ลูกค้าทาง LINE ไม่ได้ กรุณาเชื่อม LINE แล้วส่งอีกครั้งค่ะ'
    );
  } else {
    alert(
      `บันทึกการจองสำเร็จค่ะ เลขคิว ${booking.queue_number} และแจ้งแอดมินทาง Discord แล้ว ` +
      'แต่ส่งข้อความยืนยันให้ลูกค้าทาง LINE ไม่สำเร็จ กรุณาลองส่งอีกครั้งค่ะ'
    );
  }
}

async function resumePendingCheckoutBooking() {
  if (!checkoutUser) return;
  let draft;
  try {
    const serialized = sessionStorage.getItem(CHECKOUT_PENDING_KEY);
    if (!serialized) return;
    draft = JSON.parse(serialized);
  } catch (error) {
    console.error('Could not read the pending checkout booking:', error);
    clearPendingCheckoutBooking();
    return;
  }
  if (!draft || draft.userId !== checkoutUser.id ||
      !Number.isFinite(draft.createdAt) ||
      Date.now() - draft.createdAt > 15 * 60 * 1000 ||
      draft.createdAt > Date.now() + 60 * 1000 ||
      !Array.isArray(draft.cartItems) ||
      typeof draft.paymentSlipPath !== 'string' ||
      !draft.paymentSlipPath.startsWith(`${checkoutUser.id}/`) ||
      draft.paymentSlipPath.split('/').length !== 2) {
    clearPendingCheckoutBooking();
    return;
  }
  const sameCart = draft.cartItems.length === cartItems.length &&
    draft.cartItems.every((item, index) =>
      item.pkgId === cartItems[index]?.pkgId &&
      item.quantity === cartItems[index]?.quantity
    );
  if (!sameCart) {
    clearPendingCheckoutBooking();
    return;
  }
  document.getElementById('birthDate').value = draft.birthDate || '';
  document.getElementById('gender').value = draft.gender || '';
  document.getElementById('birthTime').value = draft.birthTime || '';
  document.getElementById('note').value = draft.note || '';
  document.getElementById('termsAccepted').checked = draft.termsAccepted === true;
  document.querySelector(`input[name="queueType"][value="${draft.queueType === 'urgent' ? 'urgent' : 'normal'}"]`).checked = true;
  document.getElementById('unknownBirthTime').checked = draft.unknownBirthTime === true;
  toggleUnknownBirthTime(draft.unknownBirthTime === true);
  checkoutSlipPath = draft.paymentSlipPath;
  checkoutSlipOwnerId = checkoutUser.id;
  document.getElementById('paymentSlip').required = false;
  document.getElementById('paymentSlipStatus').textContent = 'แนบสลิปเรียบร้อยแล้วค่ะ';
  renderCart();
  if (!document.getElementById('termsAccepted').checked) {
    clearPendingCheckoutBooking();
    showTermsError();
    return;
  }
  checkoutSubmissionInProgress = true;
  setCheckoutLineStatus();
  try {
    if (!checkoutLineLinked && checkoutLiffLoggedIn) {
      const result = await linkCheckoutLineAccount({ submitAfterLink: true });
      if (result === 'redirecting') return;
    }
    clearPendingCheckoutBooking();
    await saveCheckoutBooking();
  } catch (error) {
    clearPendingCheckoutBooking();
    console.error('Could not resume the pending checkout booking:', error);
    alert(`ดำเนินการจองต่อไม่สำเร็จ: ${error.message || 'กรุณาลองอีกครั้งค่ะ'}`);
  } finally {
    checkoutSubmissionInProgress = false;
    setCheckoutLineStatus();
  }
}

async function initializeCheckoutAuth() {
  updateCheckoutAuthState();
  await refreshCheckoutLiff();
  if (!checkoutSupabase) {
    setCheckoutLineStatus('ระบบสมาชิกยังไม่พร้อม กรุณาลองใหม่ภายหลังค่ะ');
    return;
  }
  checkoutSupabase.auth.onAuthStateChange((_event, session) => {
    checkoutUser = session?.user || null;
    updateCheckoutAuthState();
    if (checkoutUser) void refreshCheckoutLineLink();
  });
  const { data, error } = await checkoutSupabase.auth.getSession();
  if (error) {
    console.error('Could not check the current session:', error);
    setCheckoutLineStatus(`ตรวจสอบสถานะเข้าสู่ระบบไม่สำเร็จ: ${error.message}`);
    return;
  }
  checkoutUser = data.session?.user || null;
  updateCheckoutAuthState();
  if (checkoutUser) {
    await refreshCheckoutLineLink();
    restoreCheckoutFormDraft();
    await resumePendingCheckoutBooking();
    if (!checkoutLineLinked && checkoutLiffLoggedIn) {
      await linkCheckoutLineAccount();
    }
  } else {
    restoreCheckoutFormDraft();
    await handleCheckoutLineLoginEntry();
  }
}

initializeCheckoutPaymentControls();
void initializeCheckoutAuth();
