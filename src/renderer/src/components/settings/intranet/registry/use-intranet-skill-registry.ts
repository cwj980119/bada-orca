import { useCallback, useEffect, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import type {
  RegistrySkillList,
  RegistrySkillDetails,
  RegistrySkillPreparation
} from '../../../../../../shared/intranet/intranet-skill-registry'
import type {
  SkillInstallRequest,
  SkillInstallResult
} from '../../../../../../shared/skills/installation/skill-install-contract'

const target = { kind: 'local' } as const
const destination = { scope: 'global' } as const
const rpc = <T>(method: string, params: unknown) => callRuntimeRpc<T>(target, method, params)
export function useIntranetSkillRegistry(configuration: string) {
  const [list, setList] = useState<RegistrySkillList | null>(null)
  const [details, setDetails] = useState<RegistrySkillDetails | null>(null)
  const [preparation, setPreparation] = useState<RegistrySkillPreparation | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [result, setResult] = useState<SkillInstallResult | null>(null)
  const ownership = useRef<{
    revision: number
    preparationId: string | null
    pending: boolean
    alive: boolean
  }>({
    revision: 0,
    preparationId: null,
    pending: false,
    alive: false
  })
  const release = async () => {
    const state = ownership.current
    const id = state.preparationId
    state.preparationId = null
    if (id) {
      await rpc('intranet.skillsRelease', { preparationId: id })
    }
  }
  useEffect(() => {
    const state = ownership.current
    state.revision++
    state.alive = true
    setList(null)
    setDetails(null)
    setPreparation(null)
    setResult(null)
    setError('')
    return () => {
      state.revision++
      state.alive = false
      const id = state.preparationId
      state.preparationId = null
      if (id) {
        void callRuntimeRpc(
          target,
          'intranet.skillsRelease',
          { preparationId: id },
          { suppressFeatureInteraction: true }
        ).catch(() => undefined)
      }
    }
  }, [configuration])
  const run = useCallback(async function run<T>(
    phase: string,
    operation: () => Promise<T>,
    accept: (value: T) => void
  ) {
    const state = ownership.current
    if (state.pending) {
      return
    }
    state.pending = true
    const expected = state.revision
    setBusy(phase)
    setError('')
    setResult(null)
    try {
      const value = await operation()
      if (state.alive && expected === state.revision) {
        accept(value)
      }
    } catch (error) {
      if (state.alive && expected === state.revision) {
        setError(error instanceof Error ? error.message : 'Registry 작업에 실패했습니다.')
      }
    } finally {
      state.pending = false
      if (state.alive) {
        setBusy('')
      }
    }
  }, [])
  const browse = useCallback(
    (query = '', offset = 0) =>
      run('list', () => rpc<RegistrySkillList>('intranet.skillsList', { query, offset }), setList),
    [run]
  )
  return {
    list,
    details,
    preparation,
    busy,
    error,
    result,
    browse,
    inspect: (path: string) =>
      run(
        'details',
        async () => {
          await release()
          setPreparation(null)
          return rpc<RegistrySkillDetails>('intranet.skillsGet', { path })
        },
        setDetails
      ),
    prepare: () =>
      run(
        'prepare',
        async () => {
          if (!details) {
            throw new Error('스킬을 먼저 선택해 주세요.')
          }
          const expected = ownership.current.revision
          await release()
          if (expected !== ownership.current.revision || !ownership.current.alive) {
            throw new Error('설치 준비를 취소했습니다.')
          }
          const preparationId = createNonSecureContextUuid()
          ownership.current.preparationId = preparationId
          return rpc<RegistrySkillPreparation>('intranet.skillsPrepare', {
            path: details.skill.path,
            preparationId,
            destination
          })
        },
        setPreparation
      ),
    install: (conflictResolution?: SkillInstallRequest['conflictResolution']) =>
      run(
        'install',
        async () => {
          if (!preparation) {
            throw new Error('스킬을 다시 준비해 주세요.')
          }
          const next = await rpc<SkillInstallResult>('intranet.skillsInstall', {
            preparationId: preparation.preparationId,
            destination,
            conflictResolution
          })
          if (['installed', 'updated', 'unchanged'].includes(next.status)) {
            await release()
            setPreparation(null)
          }
          return next
        },
        setResult
      ),
    close: () => {
      ownership.current.revision++
      void release().catch(() => undefined)
      setDetails(null)
      setPreparation(null)
      setResult(null)
    },
    cancel: async () => {
      ownership.current.revision++
      try {
        await release()
        setPreparation(null)
      } catch (error) {
        setError(error instanceof Error ? error.message : '취소하지 못했습니다.')
      }
    }
  }
}
