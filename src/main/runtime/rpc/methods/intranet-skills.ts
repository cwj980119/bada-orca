import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { join } from 'node:path'
import {
  emptySkillRegistrySettings,
  RegistryListParams,
  RegistryPathParams,
  RegistryPrepareParams,
  RegistryOperationParams,
  RegistryInstallParams,
  RegistryRegisterParams,
  RegistryAuthParams,
  RegistrySecretParams
} from '../../../../shared/intranet/intranet-skill-registry'
import { readIntranetSettings } from '../../../../shared/intranet/intranet-settings'
import { IntranetSkillRegistryService } from '../../../intranet-skills/intranet-skill-registry-service'
import { IntranetSkillRegistryVault } from '../../../intranet-skills/intranet-skill-registry-vault'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../core'

const services = new WeakMap<OrcaRuntimeService, IntranetSkillRegistryService>()
function assertDesktop(context: RpcContext) {
  if (context.caller?.kind !== 'desktop') {
    throw new InvalidArgumentError('사내 Registry는 이 PC의 앱에서 사용해 주세요.')
  }
}
function connection(context: RpcContext) {
  assertDesktop(context)
  let service = services.get(context.runtime)
  if (!service) {
    service = new IntranetSkillRegistryService(
      join(getAppEnvironment().getPath('userData'), 'intranet-skill-registry'),
      context.runtime
    )
    services.set(context.runtime, service)
    const ownedService = service
    getAppEnvironment().onWillQuit(() => {
      void ownedService.dispose().catch(() => undefined)
    })
  }
  const settings =
    readIntranetSettings(context.runtime.getClientSettings().intranet).skillRegistry ??
    emptySkillRegistrySettings()
  return { service, settings }
}
export const INTRANET_SKILL_REGISTRY_METHODS = [
  defineMethod({
    name: 'intranet.skillsAuthStatus',
    permission: 'workspace',
    params: RegistryAuthParams,
    handler: ({ configuration }, context) => {
      assertDesktop(context)
      return new IntranetSkillRegistryVault().status(configuration)
    }
  }),
  defineMethod({
    name: 'intranet.skillsSaveSecret',
    permission: 'workspace',
    params: RegistrySecretParams,
    handler: ({ configuration, secret }, context) => {
      assertDesktop(context)
      return new IntranetSkillRegistryVault().save(configuration, secret)
    }
  }),
  defineMethod({
    name: 'intranet.skillsClearSecret',
    permission: 'workspace',
    params: RegistryAuthParams,
    handler: ({ configuration }, context) => {
      assertDesktop(context)
      return new IntranetSkillRegistryVault().clear(configuration)
    }
  }),
  defineMethod({
    name: 'intranet.skillsList',
    permission: 'workspace',
    params: RegistryListParams,
    handler: ({ query, offset }, context) => {
      const { service, settings } = connection(context)
      return service.client(settings).list(query, offset, context.signal)
    }
  }),
  defineMethod({
    name: 'intranet.skillsGet',
    permission: 'workspace',
    params: RegistryPathParams,
    handler: ({ path }, context) => {
      const { service, settings } = connection(context)
      return service.details(settings, path, context.signal)
    }
  }),
  defineMethod({
    name: 'intranet.skillsPrepare',
    permission: 'workspace',
    params: RegistryPrepareParams,
    handler: ({ path, preparationId, destination }, context) => {
      const { service, settings } = connection(context)
      return service.prepare(settings, path, preparationId, destination, context.signal)
    }
  }),
  defineMethod({
    name: 'intranet.skillsInstall',
    permission: 'workspace',
    params: RegistryInstallParams,
    handler: ({ preparationId, destination, conflictResolution }, context) => {
      const { service, settings } = connection(context)
      return service.install(settings, preparationId, destination, conflictResolution)
    }
  }),
  defineMethod({
    name: 'intranet.skillsRelease',
    permission: 'workspace',
    params: RegistryOperationParams,
    handler: async ({ preparationId }, context) => {
      await connection(context).service.release(preparationId)
      return { released: true }
    }
  }),
  defineMethod({
    name: 'intranet.skillsRegister',
    permission: 'workspace',
    params: RegistryRegisterParams,
    handler: (input, context) => {
      const { service, settings } = connection(context)
      return service.client(settings).register(input, context.signal)
    }
  })
] as const
