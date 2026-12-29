import { describe, expect, it } from 'vitest'
import {
  FREE_PLAN_LIMITS,
  PRO_PLAN_LIMITS,
  meterAgainstLimit,
  normalizeErisPlanId,
  parseErisPlanFromProfile
} from '../src/shared/eris-plan'

describe('eris plan', () => {
  it('normalizes plan ids from Control Hub', () => {
    expect(normalizeErisPlanId('pro')).toBe('pro')
    expect(normalizeErisPlanId('PRO')).toBe('pro')
    expect(normalizeErisPlanId('premium')).toBe('pro')
    expect(normalizeErisPlanId('free')).toBe('free')
    expect(normalizeErisPlanId(undefined)).toBe('free')
  })

  it('parses Free defaults and Pro unlimited from profile.erisPlan', () => {
    expect(parseErisPlanFromProfile({ erisPlan: 'pro' }).limits).toEqual(PRO_PLAN_LIMITS)
    expect(parseErisPlanFromProfile({ erisPlan: 'free' }).limits).toEqual(FREE_PLAN_LIMITS)
    expect(
      parseErisPlanFromProfile({
        erisPlan: 'free',
        erisLimits: { dailyRequests: 20, dailyTokens: 50_000, cloudJobsPerDay: 2 }
      }).limits
    ).toEqual({
      dailyRequests: 20,
      dailyTokens: 50_000,
      cloudJobsPerDay: 2
    })
  })

  it('meters usage against limits', () => {
    expect(meterAgainstLimit(10, null).exhausted).toBe(false)
    expect(meterAgainstLimit(75, 75).exhausted).toBe(true)
    expect(meterAgainstLimit(10, 75).remaining).toBe(65)
  })
})

it('keeps aggregate chat usage separate from hosted quota and cloud job admission', async () => {
  const { getDefaults } = await import('../electron/main/services/settings')
  const { getUsageEntitlement, assertCloudJobWithinPlan } = await import('../electron/main/services/eris-entitlements')
  const settings = structuredClone(getDefaults())
  settings.ericServices.plan = 'free'
  settings.ericServices.planLimits = { dailyRequests: 0, dailyTokens: 0, cloudJobsPerDay: 1 }
  const secret = () => null
  expect(getUsageEntitlement(settings, secret)).toMatchObject({ overLimit: false, blockedReason: null })
  expect(() => assertCloudJobWithinPlan(settings, secret)).not.toThrow()
  settings.ericServices.planLimits.cloudJobsPerDay = 0
  expect(() => assertCloudJobWithinPlan(settings, secret)).toThrow('Cloud Agent limit reached')
})
