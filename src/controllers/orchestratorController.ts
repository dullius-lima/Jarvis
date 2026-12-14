// src/controllers/orchestratorController.ts
import { Request, Response } from 'express';
import {
  processWorkflowExecution,
  processOrchestratorWorkflow,
  processarExecucaoWorkflowComCache
} from '../services/orchestratorService.js';
import * as biometricService from '../services/biometricService.js';
import { transcribeWithLocalWhisper } from '../services/whisperLocalService.js';
import { captureActiveScreenBase64 } from '../services/visionCaptureService.js';
import * as brainSocketService from '../services/brainSocketService.js';
import { synthesizeWithRamTtsWorker } from '../services/ttsWorkerService.js';


function inferWebOriginDevice(req: Request, body: any, sensorData: any) {
  const authDev = (req as any).device;
  if (authDev) {
    return {
      deviceId: authDev.device_id,
      customName: authDev.custom_name,
      deviceType: authDev.device_type || 'phone',
      platform: authDev.platform || 'android',
      modelInfo: authDev.model_info || '',
      ownerProfile: authDev.owner_profile || 'Matheus-Admin',
      isPrimary: Boolean(authDev.is_primary),
      verified: true,
      sourceChannel: String(sensorData?.inputSource || body?.inputSource || 'device_app')
    };
  }
  const ua = String(req.headers['user-agent'] || '');
  const hdrName = String(req.headers['x-client-device-name'] || body?.deviceName || sensorData?.deviceName || '').trim();
  const hdrType = String(req.headers['x-client-device-type'] || body?.deviceType || sensorData?.deviceType || '').trim();
  const hdrPlat = String(req.headers['x-client-platform'] || body?.platform || sensorData?.platform || '').trim();

  const inferredType = hdrType || (/Android TV|BRAVIA|TCL|TV/i.test(ua) ? 'tv' : /Watch|Wear/i.test(ua) ? 'watch' : /iPad|Tablet/i.test(ua) ? 'tablet' : /Android|iPhone|Mobile/i.test(ua) ? 'phone' : 'pc');
  const inferredPlat = hdrPlat || (/Windows/i.test(ua) ? 'windows' : /Android/i.test(ua) ? 'android' : /iPhone|iPad|Mac OS/i.test(ua) ? 'apple' : /Linux/i.test(ua) ? 'linux' : 'web');
  const inferredName = hdrName || (inferredPlat === 'windows' ? 'Navegador Web (PC Windows)' : inferredPlat === 'android' ? 'Navegador Web (Android)' : inferredPlat === 'apple' ? 'Navegador Web (Apple)' : 'Navegador Web');

  return {
    deviceId: String(sensorData?.deviceId || body?.deviceId || `web_${inferredType}`).trim(),
    customName: inferredName,
    deviceType: inferredType,
    platform: inferredPlat,
    modelInfo: ua.slice(0, 110),
    ownerProfile: String((req as any).user?.name || body?.identityToken || 'Matheus-Admin'),
    isPrimary: Boolean((req as any).user?.role === 'admin'),
    verified: Boolean((req as any).user),
    sourceChannel: 'web_panel'
  };
}

function safeEmit(eventPayload: any) {
  try {
    const emitFn =
      (brainSocketService as any).emitBrainEvent ||
      (brainSocketService as any).emitNeuroPulse ||
      (brainSocketService as any).emitBrainLinkEvent;

    if (typeof emitFn === 'function') {
      emitFn(eventPayload);
    }
  } catch {}
}

/**
 * Endpoint dedicado para Transcrição de Voz via Whisper Local (Small)
 * POST /api/v1/audio/transcribe
 */
export async function handleLocalAudioTranscribe(req: Request, res: Response) {
  try {
    const { audioBase64, modelSize = process.env.WHISPER_MODEL_SIZE || 'base' } = req.body || {};

    if (!audioBase64) {
      return res.status(400).json({
        success: false,
        error: 'O campo audioBase64 é obrigatório para transcrição no Whisper Local.'
      });
    }

    const result = await transcribeWithLocalWhisper(audioBase64, modelSize);
    return res.status(200).json(result);
  } catch (error: any) {
    console.error('❌ [Whisper Controller Error]:', error.message);
    return res.status(500).json({
      success: false,
      error: error.message || 'Falha no processamento de transcrição local de áudio.'
    });
  }
}

/**
 * Webhook Central de Entrada Multimodal (Voz Sentinela, Texto, Webcam Biometria e Captura de Tela)
 * POST /api/v1/webhook/ingress
 */
export async function handleWebhookIngress(req: Request, res: Response) {
  const startTime = Date.now();
  try {
    const body = req.body || {};
    const sensorData = body.sensorData || {};
    const originDevice = inferWebOriginDevice(req, body, sensorData);
    const devId = originDevice.deviceId;
    const devToken = String(req.headers['x-device-token'] || body.deviceToken || sensorData.deviceToken || '').trim();
    sensorData.deviceId = devId;
    if (devToken) sensorData.deviceToken = devToken;
    sensorData.originDevice = originDevice;
    console.log(`📡 [WebhookIngress] Origem: "${originDevice.customName}" (${originDevice.deviceId} | ${originDevice.deviceType}/${originDevice.platform})`);
    const authUser = (req as any).user;
    const authDev = (req as any).device;
    const identityToken: string = authUser?.name || authDev?.owner_profile || body.identityToken || sensorData.faceBadge || "Convidado";
    const rawSid = String(body.sessionId || sensorData.sessionId || "").trim();
    const sessionId: string = (rawSid && !/^sess_\d{10,}$/.test(rawSid)) ? rawSid : (devId ? `canal_${devId}` : (authUser ? "sess_main_admin" : "sess_guest"));

    // Aceita prompt tanto em sensorData.prompt quanto em sensorData.textPrompt ou na raiz do body
    let textPrompt: string =
      sensorData.textPrompt ||
      sensorData.prompt ||
      sensorData.text ||
      sensorData.command ||
      body.prompt ||
      body.textPrompt ||
      body.text ||
      '';

    const audioBase64: string | undefined = sensorData.audioBase64 || body.audioBase64;
    const webcamFrame: string | undefined =
      sensorData.webcamFrame || sensorData.faceFrameBase64 || body.webcamFrame;
    let screenFrame: string | undefined =
      sensorData.screenFrame ||
      sensorData.screenBase64 ||
      sensorData.imagePayload?.dataBase64 ||
      body.screenFrame;
    const requireBiometrics: boolean = Boolean(sensorData.requireBiometrics);

    // 1. Se vier áudio bruto sem texto pré-transcrito, aciona o Whisper Local
    if (!textPrompt && audioBase64) {
      console.log('🎙️ [Webhook Ingress] Áudio bruto recebido. Acionando Whisper Local (small)...');
      const sttResult = await transcribeWithLocalWhisper(audioBase64, process.env.WHISPER_MODEL_SIZE || 'base');
      if (sttResult.success && sttResult.text) {
        textPrompt = sttResult.text;
      } else {
        return res.status(400).json({
          success: false,
          error: sttResult.error || 'Não foi possível transcrever o áudio enviado.'
        });
      }
    }

    if (!textPrompt.trim()) {
      return res.status(400).json({
        success: false,
        error: 'Nenhum estímulo de texto ou voz válido foi recebido.'
      });
    }

    sensorData.textPrompt = textPrompt;
    sensorData.prompt = textPrompt;

    const tvScreenContext = String(body.tvScreenContext || sensorData.tvScreenContext || '').trim().slice(0, 650);
    if (tvScreenContext) {
      sensorData.tvScreenContext = tvScreenContext;
    }

    // 2. Validação e Governança Biométrica
    const isTrustedSession = Boolean(authUser?.role === 'admin' || authDev?.is_primary);
    let biometricStatus = {
      verified: isTrustedSession,
      confidence: isTrustedSession ? 1.0 : 0.0,
      role: isTrustedSession ? 'admin' : 'guest',
      fullName: identityToken
    };

    const isCriticalCommand =
      /\b(deletar|formatar|transferir|pix|senha|deploy|drop\s+table)\b/i.test(textPrompt) ||
      (/\bapagar\b/i.test(textPrompt) && !/\b(luz|luzes|lampada|lâmpada|abajur|led|ar|tv|som|ventilador|tomada|quarto|sala|cozinha)\b/i.test(textPrompt));

    if (webcamFrame || requireBiometrics || isCriticalCommand) {
      console.log('📷 [Biometria] Validando Crachá Biométrico para:', identityToken);
      const verifyFn = (biometricService as any).verifyBiometricIdentity;
      const enforceFn = (biometricService as any).enforceBiometricGovernance;

      if (typeof verifyFn === 'function') {
        const bioCheck: any = await verifyFn({
          identityToken,
          webcamFrameBase64: webcamFrame || '',
          frameBase64: webcamFrame || '',
          voiceSignatureHash: sensorData.voiceSignatureHash
        });

        biometricStatus = {
          verified: bioCheck?.verified ?? isTrustedSession,
          confidence: bioCheck?.confidenceScore ?? 0.95,
          role: bioCheck?.role || (isTrustedSession ? 'admin' : 'guest'),
          fullName: bioCheck?.fullName || identityToken
        };
      }

      if (typeof enforceFn === 'function') {
        const governance = enforceFn(biometricStatus, textPrompt);
        if (!governance.allowed) {
          safeEmit({
            neurotransmitter: 'CORTISOL',
            sourceNode: 'biometric_guard',
            targetNode: 'central_brain',
            intensity: 1.0,
            message: `Bloqueio de Governança: ${governance.reason}`
          });

          return res.status(403).json({
            success: false,
            sessionId,
            biometricStatus,
            error: governance.reason
          });
        }
      } else if (!biometricStatus.verified && (isCriticalCommand || requireBiometrics)) {
        safeEmit({
          neurotransmitter: 'CORTISOL',
          sourceNode: 'biometric_guard',
          targetNode: 'central_brain',
          intensity: 1.0,
          message: 'Bloqueio Biométrico! Reconhecimento inválido para comando crítico.'
        });

        return res.status(403).json({
          success: false,
          sessionId,
          biometricStatus,
          error: '⛔ Acesso Negado pelo Crachá Biométrico: Reconhecimento facial inválido para operação crítica.'
        });
      }
    }

    // 3. Captura Automática da Tela ("Olhos do JARVIS")
    const lowerPrompt = textPrompt.toLowerCase();
    const askedForScreen =
      Boolean(sensorData.captureScreen) ||
      lowerPrompt.includes('olhe minha tela') ||
      lowerPrompt.includes('olha minha tela') ||
      lowerPrompt.includes('veja a tela') ||
      lowerPrompt.includes('veja minha tela') ||
      lowerPrompt.includes('analise minha tela') ||
      lowerPrompt.includes('analise o código') ||
      lowerPrompt.includes('o que está na tela');

    if (!screenFrame && askedForScreen) {
      console.log('👁️ [Vision Capture] Comando visual detectado! Capturando tela ativa...');
      const visionRes = await captureActiveScreenBase64();
      if (visionRes.success && visionRes.base64Image) {
        screenFrame = visionRes.base64Image;
        sensorData.hasVision = true;
        sensorData.imagePayload = {
          mimeType: visionRes.mimeType || 'image/jpeg',
          dataBase64: visionRes.base64Image
        };
      }
    } else if (screenFrame && !sensorData.imagePayload) {
      sensorData.hasVision = true;
      sensorData.imagePayload = {
        mimeType: 'image/jpeg',
        dataBase64: screenFrame.replace(/^data:image\/\w+;base64,/, '')
      };
    }

    // 4. Pulso de Entrada Sensorial (Acetilcolina)
    safeEmit({
      neurotransmitter: 'ACETILCOLINA',
      sourceNode:
        sensorData.inputSource === 'python_voice_sentinel'
          ? 'auditory_cortex_whisper'
          : 'sensory_ingress',
      targetNode: 'central_brain',
      intensity: 0.85,
      message: `Estímulo recebido (${identityToken}): "${textPrompt.slice(0, 70)}"`
    });

    // 5. Executa o Orquestrador Central Multimodal
    let executionResult: any;
    const effectivePrompt = (sensorData.tvScreenContext && !screenFrame)
      ? `${textPrompt}\n[Painel visível agora na TV: ${sensorData.tvScreenContext}]`
      : textPrompt;

    const runOrchestrator = (!screenFrame && typeof processarExecucaoWorkflowComCache === 'function')
      ? processarExecucaoWorkflowComCache
      : processWorkflowExecution;

    if (typeof runOrchestrator === 'function') {
      executionResult = await runOrchestrator(
        identityToken,
        effectivePrompt,
        sessionId,
        {
          deviceId: devId,
          deviceToken: devToken,
          originDevice,
          screenFrame,
          webcamFrame,
          biometricVerified: biometricStatus.verified,
          biometricRole: biometricStatus.role,
          sensorData
        }
      );
    } else {
      executionResult = await processOrchestratorWorkflow({
        identityToken: biometricStatus.fullName,
        sessionId,
        sensorData
      });
    }

    const finalReplyText = String(executionResult?.response || executionResult?.textoFinal || '');
    const wantAudio = Boolean(body.wantAudio || sensorData.wantAudio);
    let replyAudioBase64 = '';
    if (wantAudio && finalReplyText.trim()) {
      const ttsRes = await synthesizeWithRamTtsWorker(finalReplyText).catch(() => ({ success: false, audioBase64: '' }));
      if (ttsRes?.success && ttsRes?.audioBase64) replyAudioBase64 = String(ttsRes.audioBase64);
    }

    // Resposta desestruturada na raiz para consumo imediato do front-end e composables 3D
    return res.status(200).json({
      originDevice,
      audioBase64: replyAudioBase64 || undefined,
      success: executionResult?.success ?? true,
      triggeredSuccess: executionResult?.triggeredSuccess ?? true,
      agent: executionResult?.agent || 'JARVIS',
      agentId: executionResult?.agentId || 'jarvis_core',
      nodeType: executionResult?.nodeType || 'core',
      executedTools: executionResult?.executedTools || [],
      executionTrace: executionResult?.executionTrace || [],
      rotaCompleta: executionResult?.rotaCompleta || '',
      pipelineBranches: executionResult?.pipelineBranches || [],
      memoryStored: executionResult?.memoryStored ?? true,
      memoryCount: executionResult?.memoryCount ?? 0,
      identity: identityToken,
      sessionId,
      response: executionResult?.response || executionResult?.textoFinal || '',
      transcribedText: textPrompt,
      biometricBadge: biometricStatus,
      biometricStatus,
      visionCaptured: Boolean(screenFrame),
      executionTimeMs: Date.now() - startTime,
      data: (executionResult && typeof executionResult === 'object')
        ? { ...executionResult, audioBase64: replyAudioBase64 || executionResult.audioBase64 }
        : executionResult
    });
  } catch (error: any) {
    console.error('❌ [Erro no Webhook Ingress]:', error?.message || error);
    safeEmit({
      neurotransmitter: 'CORTISOL',
      sourceNode: 'central_brain',
      targetNode: 'error_handler',
      intensity: 1.0,
      message: `Falha no processamento: ${error?.message || 'Erro interno'}`
    });

    return res.status(500).json({
      success: false,
      executionTimeMs: Date.now() - startTime,
      error: error?.message || 'Erro interno no processamento do Orquestrador.'
    });
  }
}
