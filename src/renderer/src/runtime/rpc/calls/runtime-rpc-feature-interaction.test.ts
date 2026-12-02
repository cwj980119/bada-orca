// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { RegistrySecretParams } from '../../../../../shared/intranet/intranet-skill-registry'
import { isBrowserPaneUiRuntimeRpcParams } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-feature-interaction-source'
import { callRuntimeRpc } from './runtime-rpc-call'

afterEach(() => vi.unstubAllGlobals())

it('delivers an app-entered Registry token to its strict RPC contract', async () => {
  vi.stubGlobal('window', {
    api: {
      runtime: {
        call: async (request: { params: unknown }) => {
          const input = RegistrySecretParams.parse(request.params)
          return {
            id: 'registry-save',
            ok: true,
            result: { hasToken: input.secret === 'regression.jwt.token' },
            _meta: { runtimeId: 'local-runtime' }
          }
        }
      }
    }
  })
  await expect(
    callRuntimeRpc(
      { kind: 'local' },
      'intranet.skillsSaveSecret',
      {
        configuration: {
          baseUrl: 'https://registry.company.internal',
          tokenSource: 'stored',
          tokenEnv: ''
        },
        secret: 'regression.jwt.token'
      },
      { suppressFeatureInteraction: true }
    )
  ).resolves.toEqual({ hasToken: true })
})

it('keeps browser UI attribution when browser usage recording is suppressed', async () => {
  vi.stubGlobal('window', {
    api: {
      runtime: {
        call: async (request: { params: unknown }) => ({
          id: 'browser-create',
          ok: true,
          result: {
            browserUi: isBrowserPaneUiRuntimeRpcParams(request.params)
          },
          _meta: { runtimeId: 'local-runtime' }
        })
      }
    }
  })
  await expect(
    callRuntimeRpc(
      { kind: 'local' },
      'browser.tabCreate',
      { url: 'https://example.com' },
      { suppressFeatureInteraction: true }
    )
  ).resolves.toEqual({ browserUi: true })
  await expect(
    callRuntimeRpc({ kind: 'local' }, 'browser.tabCreate', { url: 'https://example.com' })
  ).resolves.toEqual({ browserUi: false })
})
