import { pool } from '../../config/database.js';

const agentRuntimeState: Record<string, any> = {};

async function emitAgentPulse(targetSlug: string, metadata: Record<string, any>) {
  try {
    const mod: any = await import('../brainSocketService.js');
    if (typeof mod.emitBrainLinkEvent === 'function') {
      mod.emitBrainLinkEvent({
        axon_id: 'axon_vision_to_security',
        source_dendrite: 'camera_perimeter',
        target_dendrite: targetSlug,
        direction: 'FORWARD',
        intensity: 0.92,
        neurotransmitter_type: metadata.isKnown ? 'SEROTONINA' : 'ADRENALINA',
        metadata
      });
    }
  } catch {}
}

async function dispatchToSecurityAgent(eventoVisao: Record<string, any>) {
  try {
    const res = await pool.query(
      `SELECT id, name, slug, code_snippet, is_active
       FROM ai_agents
       WHERE slug = 'seguranca_cameras_custom' OR name ILIKE '%Segurança%'
       ORDER BY id ASC
       LIMIT 1;`
    );

    const agent = res.rows[0];
    if (!agent || !agent.is_active || !agent.code_snippet) {
      return { delegated: false, reason: 'agent_inactive_or_missing' };
    }

    await emitAgentPulse(agent.slug, {
      cameraId: eventoVisao.cameraId,
      isKnown: Boolean(eventoVisao.isKnown),
      category: eventoVisao.category || 'desconhecido'
    });

    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const runner = new AsyncFunction('payload', 'env', agent.code_snippet);

    const output = await runner(
      {
        query: 'evento_visao_perimetro',
        trigger: 'perimeter_vision',
        evento_visao: eventoVisao
      },
      { state: agentRuntimeState }
    );

    return {
      delegated: true,
      agent: agent.name,
      slug: agent.slug,
      tokens_used: 0,
      output
    };
  } catch (err: any) {
    return {
      delegated: false,
      error: err?.message || 'Erro ao executar Segurança & Câmeras'
    };
  }
}

export async function getVisionAutomationConfig() {
  return { delegated_to_agent: 'seguranca_cameras_custom' };
}

export async function saveVisionAutomationConfig(patch: any) {
  return { delegated_to_agent: 'seguranca_cameras_custom', ...patch };
}

export async function triggerEmptyHouseDeterrence(params: {
  cameraId?: string;
  vehicleType?: string | null;
  plate?: string | null;
  forceTest?: boolean;
}) {
  return await dispatchToSecurityAgent({
    action_type: 'deterrence_check',
    cameraId: params.cameraId || 'cam2',
    isKnown: false,
    category: 'desconhecido',
    vehicleType: params.vehicleType || null,
    plate: params.plate || null,
    forceTest: Boolean(params.forceTest)
  });
}

export async function announcePerimeterOnAlexa(params: {
  cameraId?: string;
  isKnown?: boolean;
  category?: string;
  label?: string | null;
  plate?: string | null;
  vehicleType?: string | null;
  vehicleModel?: string | null;
  vehicleColor?: string | null;
  scheduleStatus?: string;
  customSummary?: string;
  forceTest?: boolean;
}) {
  return await dispatchToSecurityAgent({
    action_type: 'perimeter_event',
    ...params
  });
}
