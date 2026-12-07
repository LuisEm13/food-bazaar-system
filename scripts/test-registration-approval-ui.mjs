import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(process.env.KKC_PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.KKC_PLAYWRIGHT_MODULE).href : 'playwright-core');
const app = process.env.KKC_TEST_APP || 'http://127.0.0.1:4180';
const width = Number(process.env.KKC_UI_WIDTH || 390);
const browser = await chromium.launch({ executablePath:process.env.KKC_CHROMIUM, headless:true });
const stamp = '2026-12-01T01:00:00Z';
const account = (name,email,status,role='staff',superAdmin=false) => ({
  id:crypto.randomUUID(),display_name:name,account_email:email,role,is_super_admin:superAdmin,
  approval_status:status,active:status==='approved',created_at:stamp,approved_at:status==='approved' ? stamp : null,
});
const owner = account('Fixture Owner','owner@example.test','approved','admin',true);
const regular = account('Regular Admin','admin@example.test','approved','admin');
const applicant = account('Fixture Applicant','applicant@example.test','pending');
const other = account('Another Applicant','other@example.test','pending');
const suspended = account('Suspended User','suspended@example.test','suspended');
const accounts = [owner,regular,applicant,other,suspended];
const first = 'a'.repeat(64);
const second = 'b'.repeat(64);
const requests = { [first]:applicant, [second]:other };
const calls = [];
const errors = [];
let deletionAttempt = 0;
const jwt = (account) => Buffer.from('{"alg":"HS256"}').toString('base64url') + '.'
  + Buffer.from(JSON.stringify({ sub:account.id,exp:Math.floor(Date.now()/1000)+3600 })).toString('base64url') + '.dGVzdA';
const authUser = (account, verified=true) => ({
  id:account.id,email:account.account_email,role:'authenticated',aud:'authenticated',app_metadata:{},
  user_metadata:{ display_name:account.display_name },created_at:stamp,
  ...(verified ? { email_confirmed_at:stamp } : { confirmation_sent_at:stamp }),
  identities:[{ id:account.id }],
});
const headers = {
  'access-control-allow-origin':'*',
  'access-control-allow-methods':'GET,POST,OPTIONS',
  'access-control-allow-headers':'*',
};
const endpoint = 'https://bazaar-test.supabase.co/**';

async function newPage() {
  const context = await browser.newContext({ viewport:{ width,height:870 }, isMobile:width<600, hasTouch:width<600 });
  await context.addInitScript(() => localStorage.setItem('kkc-language','en'));
  const page = await context.newPage();
  page.on('pageerror',(error) => errors.push(error.message));
  await context.route(endpoint,async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    if (method === 'OPTIONS') return route.fulfill({ status:204,headers });
    const respond = (json,status=200) => route.fulfill({ json,status,headers });
    const bearer = request.headers().authorization?.split(' ')[1];
    const caller = bearer?.includes('.') ? accounts.find((record) => {
      const payload = JSON.parse(Buffer.from(bearer.split('.')[1],'base64url').toString('utf8'));
      return record.id===payload.sub;
    }) : null;
    if (path === '/auth/v1/signup') {
      calls.push({ path,method });
      return respond({ user:authUser(applicant,false) });
    }
    if (path === '/auth/v1/recover') {
      calls.push({ path,method,redirect:url.searchParams.get('redirect_to') });
      return respond({});
    }
    if (path === '/auth/v1/token') {
      const person = accounts.find((account) => account.account_email === request.postDataJSON().email);
      if (!person) return respond({ msg:'Invalid login credentials' },400);
      return respond({ access_token:jwt(person),refresh_token:'test-refresh',expires_in:3600,token_type:'bearer',user:authUser(person) });
    }
    if (path === '/auth/v1/logout') return route.fulfill({ status:204,headers });
    if (path === '/functions/v1/manage-bazaar-users') {
      const input = request.postDataJSON();
      calls.push({ path,method,action:input.action,id:input.id });
      if (input.action !== 'delete' || !caller?.is_super_admin || input.id !== applicant.id) return respond({ error:'Not authorized' },403);
      deletionAttempt++;
      if (deletionAttempt === 1) {
        await new Promise((resolve) => setTimeout(resolve,500));
        return respond({ error:'Deletion could not be confirmed. Please retry.' },409);
      }
      if (deletionAttempt === 2) return respond({ id:applicant.id });
      accounts.splice(accounts.indexOf(applicant),1);
      return respond({ id:applicant.id,deleted:true,profile_retained:false });
    }
    if (path === '/rest/v1/profiles') {
      const id = url.searchParams.get('id')?.slice(3);
      const selected = id ? accounts.filter((account) => account.id===id) : accounts;
      return respond(request.headers().accept?.includes('application/vnd.pgrst.object') ? selected[0] : selected);
    }
    if (path === '/rest/v1/system_settings') return respond({ id:true,system_name:'KKC Food Bazaar',organization:'KKC Food Bazaar' });
    if (path.startsWith('/rest/v1/rpc/')) {
      const operation = path.split('/').at(-1);
      const input = request.postDataJSON();
      calls.push({ operation,method,action:input?.p_action,reason:input?.p_reason });
      if (operation === 'pending_registration_count') return respond(accounts.filter((account) => account.approval_status === 'pending').length);
      if (operation === 'review_registration_token' || operation === 'manage_registration') {
        if (!caller?.is_super_admin) return respond({ code:'42501',message:'Not authorized' },403);
        const chosen = requests[input.p_token];
        if (chosen?.approval_status !== 'pending') return respond({ message:'This approval link has expired.' },400);
        if (operation === 'review_registration_token') return respond({ name:chosen.display_name,email:chosen.account_email,registered_at:stamp });
        chosen.approval_status = input.p_action === 'approve' ? 'approved' : 'rejected';
        chosen.active = chosen.approval_status === 'approved';
        return respond(null);
      }
      return respond([]);
    }
    return respond([]);
  });
  return page;
}

const wait = (locator) => locator.waitFor({ timeout:10000 });
const link = (action,token) => app + '/account-approval#action=' + action + '&token=' + token;
async function login(page,email) {
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password',{ exact:true }).fill('fixture-password');
  await page.getByRole('button',{ name:'Mag-login',exact:true }).click();
}
const viewportFits = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);

try {
  const page = await newPage();
  await page.goto(app + '/sign-up');
  await page.getByLabel('Full Name').fill(applicant.display_name);
  await page.getByLabel('Email address').fill(applicant.account_email);
  await page.getByLabel('Password',{ exact:true }).fill('fixture-password');
  await page.getByLabel('Confirm Password').fill('fixture-password');
  await page.getByRole('button',{ name:'Create account' }).click();
  await wait(page.getByRole('heading',{ name:'Account Pending Approval' }));
  await wait(page.getByText(applicant.account_email,{ exact:true }));
  assert.ok(await viewportFits(page));
  await page.getByRole('link',{ name:'Back to Login' }).click();
  await page.getByRole('link',{ name:'Nakalimutan ang Password?' }).click();
  await page.getByLabel('Email address').fill(applicant.account_email);
  await page.getByRole('button',{ name:'Send reset link' }).click();
  await wait(page.getByText('If this account exists, a password reset link will arrive by email.'));
  assert.deepEqual(calls.find((call) => call.path === '/auth/v1/recover'),{ path:'/auth/v1/recover',method:'POST',redirect:app + '/reset-password' });
  await page.getByRole('link',{ name:'Back to sign in' }).click();
  await login(page,applicant.account_email);
  await wait(page.getByText('Your account is still awaiting administrator approval.',{ exact:false }));
  await page.goto(app + '/orders/new');
  await wait(page.getByRole('heading',{ name:'Account Pending Approval' }));
  await page.getByRole('button',{ name:'Back to Login' }).click();
  await wait(page.getByRole('heading',{ name:'Magandang araw!' }));

  await page.goto(link('review',first));
  await wait(page.getByRole('link',{ name:'Sign in to continue' }));
  assert.equal(calls.filter((call) => call.operation === 'manage_registration' || call.operation === 'review_registration_token').length,0);
  await page.getByRole('link',{ name:'Sign in to continue' }).click();
  await login(page,regular.account_email);
  await wait(page.getByText('Only an authorized super administrator can review this registration.'));
  await page.goto(app + '/users');
  await wait(page.getByRole('heading',{ name:'Access unavailable' }));
  await page.getByRole('button',{ name:'Sign out' }).click();

  await page.goto(link('review',first));
  await page.getByRole('link',{ name:'Sign in to continue' }).click();
  await login(page,owner.account_email);
  await wait(page.getByText(applicant.account_email,{ exact:true }));
  assert.equal(calls.filter((call) => call.operation === 'manage_registration').length,0);
  assert.ok(await viewportFits(page));
  await page.getByRole('link',{ name:'Approve Account',exact:true }).click();
  assert.equal(calls.filter((call) => call.operation === 'manage_registration').length,0);
  await page.getByRole('button',{ name:'Confirm Approval' }).click();
  await wait(page.getByRole('heading',{ name:'Account Approved' }));
  assert.equal(new URL(page.url()).hash,'');
  await page.getByRole('link',{ name:'Go to User Management' }).click();
  await wait(page.getByRole('heading',{ name:'User Management' }));
  const menu = page.getByRole('button',{ name:'Open navigation' });
  const mobile = await menu.isVisible();
  if (mobile) await menu.click();
  await wait(page.getByRole('link',{ name:'User Management (1 pending)',exact:true }));
  if (mobile) await page.locator('#app-sidebar').getByRole('button',{ name:'Close navigation' }).click();
  await page.getByLabel('Account status').selectOption('pending');
  await wait(page.getByRole('cell',{ name:other.display_name,exact:true }));
  assert.equal(await page.getByRole('cell',{ name:applicant.display_name }).count(),0);
  assert.ok(await viewportFits(page));

  await page.goto(link('reject',second));
  await page.getByLabel('Rejection reason (optional)').fill('Please contact us.');
  await page.getByRole('button',{ name:'Confirm Rejection' }).click();
  await wait(page.getByRole('heading',{ name:'Registration Rejected' }));
  assert.deepEqual(calls.filter((call) => call.operation === 'manage_registration').map(({ action,method,reason }) => [action,method,reason]),
    [['approve','POST',null],['reject','POST','Please contact us.']]);
  assert.ok(calls.filter((call) => call.operation === 'review_registration_token').every((call) => call.method==='POST'));

  const staffPage = await newPage();
  await staffPage.goto(app + '/orders/new');
  await login(staffPage,applicant.account_email);
  await wait(staffPage.getByRole('heading',{ name:'New Order' }));
  await staffPage.close();
  for (const [account,statusText] of [
    [other,'Your account registration was not approved. Please contact the administrator for assistance.'],
    [suspended,'Your account has been suspended. Please contact the administrator.'],
  ]) {
    const blocked = await newPage();
    await blocked.goto(app + '/login');
    await login(blocked,account.account_email);
    await wait(blocked.getByText(statusText));
    await blocked.close();
  }
  await page.goto(app + '/users');
  const row = page.getByRole('row').filter({ hasText:applicant.account_email });
  await wait(row);
  await row.getByRole('button',{ name:'Actions for ' + applicant.display_name }).click();
  await row.getByRole('button',{ name:'Delete user' }).click();
  const deletion = page.getByRole('dialog',{ name:'Delete user' });
  await deletion.getByRole('button',{ name:'Delete user' }).click();
  await wait(deletion.getByRole('button',{ name:'Deleting…' }));
  assert.equal(await deletion.getByRole('button',{ name:'Deleting…' }).isDisabled(),true);
  await wait(deletion.getByText('Deletion could not be confirmed. Please retry.'));
  assert.equal(await row.count(),1);
  await deletion.getByRole('button',{ name:'Delete user' }).click();
  await wait(deletion.getByText('Could not confirm the account was deleted. Please try again.'));
  assert.equal(await row.count(),1);
  await deletion.getByRole('button',{ name:'Delete user' }).click();
  await wait(page.getByText('Account and profile deleted.',{ exact:true }));
  await row.waitFor({ state:'detached',timeout:10000 });
  assert.equal(calls.filter((call) => call.action === 'delete').length,3);
  assert.deepEqual(errors,[]);
  console.log('Passed signup, approval, rejection, access controls, and verified deletion UI with failure and retry at ' + width + 'px.');
} finally {
  await browser.close();
}
