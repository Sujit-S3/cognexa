import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'

test('built same-origin UI uses real API cookies and protected sessions', async ({ page, request, context }) => {
  const suffix = randomUUID().slice(0, 8)
  const email = `learner-${suffix}@cognexa.test`
  const name = 'Fictional Learner'
  const password = randomUUID()

  const health = await request.get('/health/ready')
  expect(health.ok()).toBe(true)
  expect(await health.json()).toMatchObject({ database: 'connected' })
  const api404 = await request.get('/api/v1/not-a-real-route', { headers: { accept: 'text/html' } })
  expect(api404.status()).toBe(404)
  expect(api404.headers()['content-type']).toContain('application/json')
  const home = await request.get('/', { headers: { accept: 'text/html' } })
  expect(home.status()).toBe(200)
  expect(home.headers()['x-robots-tag']).toBe('noindex, nofollow')
  expect(await home.text()).not.toContain('https://cognexa.app')

  const registration = await request.post('/api/v1/auth/register', {
    data: {
      username: `learner-${suffix}`,
      email,
      name,
      mobile: '555-010-0000',
      password,
      passwordConfirm: password,
      role: 'student',
    },
  })
  expect(registration.status()).toBe(201)

  await page.goto('/dashboard')
  await expect(page).toHaveURL(/\/auth\/login/)
  await page.getByPlaceholder('you@example.com').fill(email)
  await page.getByPlaceholder('••••••••••••').fill(password)
  await page.getByRole('button', { name: /Sign In/ }).click()
  await expect(page).toHaveURL(/\/dashboard/)
  await expect(page.getByRole('heading', { name: `Welcome back, ${name}` })).toBeVisible()
  expect(await context.cookies()).toEqual(
    expect.arrayContaining([expect.objectContaining({ name: 'cognexa_refresh', httpOnly: true, sameSite: 'Lax' })])
  )
  await page.reload()
  await expect(page.getByRole('heading', { name: `Welcome back, ${name}` })).toBeVisible()
  const [logout] = await Promise.all([
    page.waitForResponse((response) => response.url().endsWith('/api/v1/auth/logout')),
    page.getByTitle('Sign out').click(),
  ])
  expect(logout.ok()).toBe(true)
  await expect(page).toHaveURL('http://127.0.0.1:4401/')
  expect((await context.cookies()).some((cookie) => cookie.name === 'cognexa_refresh')).toBe(false)
  await page.goto('/dashboard')
  await expect(page).toHaveURL(/\/auth\/login/)
})
