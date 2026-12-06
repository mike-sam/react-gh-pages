import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import TagSelector from '../TagSelector';
import Remark from '../Remark';
import Log from '../Log';
import Output from '../Output';
import '../App.css';
import ExpenseDateTimeRow from '../components/ExpenseDateTimeRow';
import { focusElement } from '../utils/keyboardNavigation';
import PageChrome from '../components/PageChrome';
import EntryUrlExamples from '../components/EntryUrlExamples';
import AmountTripleRow from '../components/AmountTripleRow';
import TaxAddonStrip, { computeFinalAmount, formatTaxAddonTags } from '../components/TaxAddonStrip';
import QuickReceiptScan from '../components/QuickReceiptScan';
import CameraAICapture from '../components/CameraAICapture';
import ReceiptPhotoEditor from '../components/ReceiptPhotoEditor';
import { useOfflineQueue } from '../context/QueueContext';
import {
  aiModelAnswerLabel,
  aiModelStatusLabel,
  analyzeReceiptPhoto,
  applyAiSuggestion,
  DEFAULT_AI_MODELS,
  defaultPromptLibrary,
  DEFAULT_RECEIPT_PROMPT_TEMPLATE,
  formatAiCurlCopy,
  formatAiFallbackCopy,
  formatTokenUsage,
  formatWhen,
  loadAiPrompt,
  loadRememberModel,
  peekAiPrompt,
  parseAiSuggestions,
  parseLifePhotoJson,
  recordAiSuggestion,
  promptOptionLabel,
  promptLibraryWarn,
  promptsForContext,
  receiptPromptFor,
  receiptPromptParts,
  resolveSuggestionTimes,
  applyAiModelChoice,
  saveAiModelChoice,
  saveRememberModel,
  savePromptLibrary,
  sendTelegramPhotos,
  suggestionSummary,
} from '../utils/aiSuggest';
import { calendarBlockPayload } from '../utils/calendarTrackUrl';
import UrlTemplateBar from '../components/UrlTemplateBar';
import { API_ENDPOINTS } from '../config';
import { getStoredAccessHash } from '../utils/accessGate';
import { copyText } from '../utils/platform';
import { useSmartLocation } from '../hooks/useSmartLocation';
import { formatRelativeTimeShort, toMapsUrl } from '../utils/locationStorage';
import { labelFromCoveringPlace, pinMerchantIfNearHere, rememberNamedPoint } from '../utils/landmarkRegions';
import {
  asDraftDate,
  clearExpenseDraft,
  durablePhotoUrl,
  hydrateDraftPhotos,
  loadBootExpenseDraft,
  saveExpenseDraft,
} from '../utils/expenseDraft';
import { getBuildVersion } from '../utils/buildInfo';
import {
  loadExpenseHistory,
  pushExpenseHistory,
  clearExpenseHistory,
} from '../utils/expenseHistory';
import SectionHead from '../components/SectionHead';
import {
  ensureAppBootstrap,
  ensurePaymentOptions,
  readPaymentOptionsCache,
  subscribeAppBootstrap,
  transformPaymentOptions,
} from '../utils/appBootstrap';
import { applyHash, getHashPath, hrefFor, ROUTES } from '../utils/routing';
import { normalizePlate } from '../utils/vehicles';
import {
  parseExpenseQuickDraft,
  clearExpenseQuickQuery,
  getMergedQueryParams,
  resolvePaymentMethod,
} from '../utils/expenseQuickUrl';
import { ObligationsPanel } from './ObligationsPage';
import ExpenseSummary from '../components/ExpenseSummary';
import { invalidateExpenseSummaryCache } from '../utils/expenseSummary';
import { invalidateEatPlacesCache } from '../utils/eatPlaces';
import { formatReceiptSize } from '../utils/receiptPhoto';

function ledgerFromLocation() {
  if (getHashPath() === ROUTES.OBLIGATIONS) return 'scheduled';
  const tab = getMergedQueryParams().get('tab');
  if (tab === 'scheduled') return 'scheduled';
  if (tab === 'summary') return 'summary';
  return 'now';
}

function expenseAiSeed() {
  const cached = peekAiPrompt();
  const prompts = cached?.prompts?.length ? cached.prompts : defaultPromptLibrary();
  const general = prompts.find((row) => row.mode === 'expense' && !row.cat && !row.subcat);
  return {
    fetched: Boolean(cached),
    prompts,
    template: cached?.template || general?.template || DEFAULT_RECEIPT_PROMPT_TEMPLATE,
    models: cached?.models?.length ? cached.models : DEFAULT_AI_MODELS,
    prefer: cached?.prefer || 'gemini:gemini-3.5-flash-lite',
    rotate: Boolean(cached?.rotate),
  };
}

function ExpensePage() {
  const { enqueueAndSend } = useOfflineQueue();
  const { location: smartLoc, mapsUrl, setCachedLocation, resolveForAction } = useSmartLocation();
  const quickAppliedRef = useRef(false);
  const pendingSilentRef = useRef(false);
  const silentAbortRef = useRef(null);
  const [paymentsReady] = useState(true);
  const [boot] = useState(() => loadBootExpenseDraft());
  /** silent countdown UI: armed | sending | aborted | null */
  const [silentPhase, setSilentPhase] = useState(null);
  const [silentRemainMs, setSilentRemainMs] = useState(0);
  const [draftReady, setDraftReady] = useState(false);
  const draftSnapRef = useRef(null);

  const [selectedTag, setSelectedTag] = useState(boot?.selectedTag || null);
  const [input, setInput] = useState(boot?.input || '');
  const [remark, setRemark] = useState(boot?.remark || '');
  const [carPlate, setCarPlate] = useState(boot?.carPlate || '');
  const [tripInfo, setTripInfo] = useState(boot?.tripInfo || '');
  const [mileage, setMileage] = useState(boot?.mileage || '');
  const [amount, setAmount] = useState(boot?.amount || '');
  const [currency, setCurrency] = useState(boot?.currency || 'MYR');
  const [log, setLog] = useState(() => loadExpenseHistory());
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [output, setOutput] = useState(() => {
    try {
      const note = sessionStorage.getItem('lifePhotoNotice');
      if (note) {
        sessionStorage.removeItem('lifePhotoNotice');
        return note;
      }
    } catch {
      /* ignore */
    }
    return boot?.savedAt ? `已還原本機暫存（${formatRelativeTimeShort(boot.savedAt)}）` : '';
  });
  const [selectedDateTime, setSelectedDateTime] = useState(
    () => asDraftDate(boot?.selectedDateTime, new Date())
  );
  const [eventStart, setEventStart] = useState(() => asDraftDate(boot?.eventStart));
  const [eventEnd, setEventEnd] = useState(() => asDraftDate(boot?.eventEnd));
  const [paymentMethod, setPaymentMethod] = useState(boot?.paymentMethod || '');
  const [simpleDescription, setSimpleDescription] = useState(boot?.simpleDescription || '');
  const [photos, setPhotos] = useState(() => hydrateDraftPhotos(boot?.photos));
  const plateTagRef = useRef('');
  const [editPhotoIndex, setEditPhotoIndex] = useState(-1);
  /** When set, submit keeps this id → GAS Replace Into（編輯既有筆） */
  const [editingId, setEditingId] = useState(boot?.editingId ?? null);
  /** Tax/service addons — do not mutate main amount input */
  const [taxAddons, setTaxAddons] = useState(() =>
    Array.isArray(boot?.taxAddons) ? boot.taxAddons : []
  );
  const [paymentOptions, setPaymentOptions] = useState(
    () => transformPaymentOptions(readPaymentOptionsCache({ allowStale: true }))
  );
  const [currencyConversions, setCurrencyConversions] = useState([]);
  const [isAmountManuallySet, setIsAmountManuallySet] = useState(
    () => Boolean(boot?.isAmountManuallySet)
  );
  const [itemizedTotal, setItemizedTotal] = useState(0);
  const [fuelPrice, setFuelPrice] = useState(boot?.fuelPrice || '');
  const [fuelType, setFuelType] = useState(boot?.fuelType || '');
  const [aiBusyIndex, setAiBusyIndex] = useState(-1);
  const [aiError, setAiError] = useState('');
  const [aiSuggestions, setAiSuggestions] = useState([]);
  const [aiMeta, setAiMeta] = useState({ model: '', prompt: '', photoHash: '', photoIndex: -1 });
  const [aiPicked, setAiPicked] = useState(null);
  const [aiCopied, setAiCopied] = useState('');
  const [aiLocMsg, setAiLocMsg] = useState('');
  const [aiSeed] = useState(expenseAiSeed);
  const [aiTemplate, setAiTemplate] = useState(aiSeed.template);
  const [aiTemplateSaved, setAiTemplateSaved] = useState(aiSeed.template);
  const [aiTplLoaded, setAiTplLoaded] = useState(aiSeed.fetched);
  const [quickScanMsg, setQuickScanMsg] = useState('');
  const [quickCropIndex, setQuickCropIndex] = useState(-1);
  const aiFollowRef = useRef(null);
  const [aiTplBusy, setAiTplBusy] = useState(false);
  const [aiTplMsg, setAiTplMsg] = useState('');
  const [itemizedImport, setItemizedImport] = useState(() =>
    boot?.itemizedItems?.length
      ? { key: `draft-${boot.savedAt || Date.now()}`, items: boot.itemizedItems }
      : null
  );
  const [calendarEventId, setCalendarEventId] = useState(boot?.calendarEventId || '');
  const [aiCalAsk, setAiCalAsk] = useState(null);
  const [aiPaste, setAiPaste] = useState('');
  const [aiPromptView, setAiPromptView] = useState('edit');
  const [aiModels, setAiModels] = useState(aiSeed.models);
  const aiSeedPrefer = String(aiSeed.prefer || '');
  const [aiPrefer, setAiPrefer] = useState(
    aiSeedPrefer.includes(':') ? aiSeedPrefer.split('|')[0] : 'gemini:gemini-3.5-flash-lite'
  );
  const [aiRotate, setAiRotate] = useState(
    Boolean(aiSeed.rotate) || aiSeedPrefer === 'auto' || aiSeedPrefer.endsWith('|rotate')
  );
  const [aiRememberModel, setAiRememberModel] = useState(() => loadRememberModel());
  const [aiPrompts, setAiPrompts] = useState(aiSeed.prompts);
  const [aiPromptId, setAiPromptId] = useState('');
  const [aiPromptScope, setAiPromptScope] = useState('any');
  const [aiPromptManage, setAiPromptManage] = useState(false);
  const [recordToTelegram, setRecordToTelegram] = useState(() => {
    try {
      return sessionStorage.getItem('lifePhotoRecord') === '1';
    } catch {
      return false;
    }
  });
  const [aiAskIndex, setAiAskIndex] = useState(-1);
  const [aiAskPack, setAiAskPack] = useState(false);
  const [aiStatus, setAiStatus] = useState('');
  const aiPromptRef = useRef(null);
  const aiLock = useRef(false);

  const hasUnsavedInput = useMemo(() => {
    const amt = String(amount || '').trim();
    const hasAmount = amt !== '' && amt !== '0' && amt !== '0.00';
    return Boolean(
      selectedTag ||
        String(input || '').trim() ||
        hasAmount ||
        String(remark || '').trim() ||
        String(simpleDescription || '').trim() ||
        String(carPlate || '').trim() ||
        (Array.isArray(photos) && photos.length) ||
        (Array.isArray(taxAddons) && taxAddons.length) ||
        editingId != null
    );
  }, [selectedTag, input, amount, remark, simpleDescription, carPlate, photos, taxAddons, editingId]);

  const promptPreview = useMemo(
    () =>
      receiptPromptParts(aiTemplate, {
        tag: selectedTag,
        title: input,
        when: formatWhen(selectedDateTime),
        lat: smartLoc?.lat,
        lng: smartLoc?.lng,
      }),
    [aiTemplate, selectedTag, input, selectedDateTime, smartLoc]
  );

  const fetchAiConfig = useCallback(async () => {
    setAiTplBusy(true);
    try {
      const data = await loadAiPrompt();
      const keepEdit = aiTemplate !== aiTemplateSaved;
      if (!keepEdit) {
        setAiTemplate(data.template);
        setAiTemplateSaved(data.template);
      }
      setAiTplLoaded(true);
      if (data.model) {
        setAiMeta((m) => (m.model ? m : { ...m, model: data.model }));
      }
      if (Array.isArray(data.models) && data.models.length) setAiModels(data.models);
      if (data.prefer) setAiPrefer(String(data.prefer).split('|')[0]);
      setAiRotate(Boolean(data.rotate));
      if (Array.isArray(data.prompts) && data.prompts.length) setAiPrompts(data.prompts);
      const label = aiModelStatusLabel(data.models, data.prefer);
      setAiTplMsg(
        keepEdit
          ? '已讀取。這份未儲存的內容留著'
          : label
            ? `已讀取 · ${label}`
            : '已讀取，未設 APIKey'
      );
      return data.template;
    } catch (err) {
      setAiTplMsg(String(err.message || '讀取失敗').slice(0, 80));
      return aiTemplate;
    } finally {
      setAiTplBusy(false);
    }
  }, [aiTemplate, aiTemplateSaved]);

  const pickAiModel = async (value) => {
    const sep = String(value || '').indexOf(':');
    if (sep < 1) return;
    setAiPrefer(value);
    try {
      const saved = aiRememberModel
        ? await saveAiModelChoice(value.slice(0, sep), value.slice(sep + 1), aiRotate)
        : applyAiModelChoice(value.slice(0, sep), value.slice(sep + 1), aiRotate);
      setAiPrefer(saved);
      if (aiRememberModel) {
        setAiTplMsg('模型已存');
        window.setTimeout(() => setAiTplMsg(''), 1600);
      }
    } catch (err) {
      setAiTplMsg(String(err.message || '模型沒存成').slice(0, 80));
    }
  };

  const toggleAiRotate = async (checked) => {
    const sep = String(aiPrefer || '').indexOf(':');
    if (sep < 1) return;
    setAiRotate(checked);
    try {
      if (aiRememberModel) await saveAiModelChoice(aiPrefer.slice(0, sep), aiPrefer.slice(sep + 1), checked);
      else applyAiModelChoice(aiPrefer.slice(0, sep), aiPrefer.slice(sep + 1), checked);
      setAiTplMsg(checked ? '先用這個模型，失敗再試下一個' : '只用這個模型');
      window.setTimeout(() => setAiTplMsg(''), 1600);
    } catch (err) {
      setAiTplMsg(String(err.message || '模型沒存成').slice(0, 80));
    }
  };

  const toggleAiRemember = async (checked) => {
    setAiRememberModel(checked);
    saveRememberModel(checked);
    if (!checked) {
      setAiTplMsg('這次更換不寫進試算表');
      window.setTimeout(() => setAiTplMsg(''), 1600);
      return;
    }
    const sep = String(aiPrefer || '').indexOf(':');
    if (sep < 1) return;
    try {
      await saveAiModelChoice(aiPrefer.slice(0, sep), aiPrefer.slice(sep + 1), aiRotate);
      setAiTplMsg('已存。之後更換也會寫進設定');
      window.setTimeout(() => setAiTplMsg(''), 1600);
    } catch (err) {
      setAiTplMsg(String(err.message || '模型沒存成').slice(0, 80));
    }
  };

  const promptMode = recordToTelegram ? 'both' : 'expense';
  const shownPrompts = useMemo(
    () => promptsForContext(aiPrompts, { mode: promptMode, cat: selectedTag, subcat: input }),
    [aiPrompts, promptMode, selectedTag, input]
  );

  useEffect(() => {
    if (!shownPrompts.length) return undefined;
    if (shownPrompts.some((row) => row.id === aiPromptId)) return undefined;
    const best = shownPrompts[0];
    setAiPromptId(best.id);
    setAiTemplate(best.template);
    setAiTemplateSaved(best.template);
    return undefined;
  }, [shownPrompts, aiPromptId]);

  useEffect(() => {
    const cat = String(selectedTag || '').trim();
    const sub = String(input || '').trim();
    if (aiPromptScope === 'sub' && !sub) {
      setAiPromptScope(cat ? 'cat' : 'any');
      if (!cat) setAiTplMsg('沒有分類，改用通用');
    } else if (aiPromptScope === 'cat' && !cat) {
      setAiPromptScope('any');
      setAiTplMsg('沒有分類，改用通用');
    }
  }, [aiPromptScope, selectedTag, input]);

  const pickPrompt = (id) => {
    const row = aiPrompts.find((item) => item.id === id);
    if (!row) return;
    setAiPromptId(id);
    setAiTemplate(row.template);
    setAiTemplateSaved(row.template);
  };

  const addPrompt = () => {
    const name = String(window.prompt('這份 prompt 的名稱') || '').trim();
    if (!name) return;
    const cat = aiPromptScope === 'any' ? '' : String(selectedTag || '').trim();
    const subcat = aiPromptScope === 'sub' ? String(input || '').trim() : '';
    if (aiPromptScope !== 'any' && !cat) {
      setAiTplMsg('先選分類再新增專用 prompt');
      return;
    }
    const row = {
      id: `p${Date.now()}`,
      label: name,
      mode: promptMode,
      cat,
      subcat,
      template: aiTemplate,
    };
    const nextLen = aiPrompts.length + 1;
    setAiPrompts((prev) => [...prev, row]);
    setAiPromptId(row.id);
    setAiTemplateSaved('');
    const warn = promptLibraryWarn(nextLen);
    setAiTplMsg(warn ? `${warn}。按儲存才寫進試算表` : '已加到清單，按儲存才寫進試算表');
  };

  const deletePrompt = () => {
    const row = aiPrompts.find((item) => item.id === aiPromptId);
    if (!row) return;
    if (!window.confirm(`確定刪除「${promptOptionLabel(row)}」？取消就保留。按儲存才寫進試算表。`)) return;
    const next = aiPrompts.filter((item) => item.id !== row.id);
    const best = promptsForContext(next, { mode: promptMode, cat: selectedTag, subcat: input })[0];
    setAiPrompts(next);
    if (best) {
      setAiPromptId(best.id);
      setAiTemplate(best.template);
    }
    setAiTemplateSaved('');
    const warn = promptLibraryWarn(next.length);
    setAiTplMsg(warn ? `${warn}。按儲存才寫進試算表` : '已從清單移除，按儲存才寫進試算表');
  };

  const saveAiTemplate = async () => {
    setAiTplBusy(true);
    setAiTplMsg('');
    try {
      const base = aiPrompts.length ? aiPrompts : shownPrompts;
      const next = base.map((row) => (row.id === aiPromptId ? { ...row, template: aiTemplate } : row));
      const saved = await savePromptLibrary(next);
      setAiPrompts(saved);
      setAiTemplateSaved(aiTemplate);
      setAiTplMsg('已儲存到 AI / Prompts');
    } catch (err) {
      setAiTplMsg(String(err.message || '儲存失敗').slice(0, 80));
    } finally {
      setAiTplBusy(false);
    }
  };

  useEffect(() => {
    const plate = normalizePlate(carPlate);
    const active = selectedTag === '交通出行' && plate && plate !== 'OTHER';
    const tag = active ? `#${plate}` : '';
    const prevTag = plateTagRef.current;
    if (prevTag === tag) return;
    setSimpleDescription((text) => {
      let next = String(text || '');
      if (prevTag) {
        next = next
          .replace(new RegExp(`\\s*${prevTag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'), '')
          .replace(/[ \t]{2,}/g, ' ')
          .trim();
      }
      if (tag && !new RegExp(`#${plate}\\b`, 'i').test(next)) next = `${next} ${tag}`.trim();
      return next;
    });
    plateTagRef.current = tag;
  }, [selectedTag, carPlate]);

  const reviewAiPrompt = (index, pack = false) => {
    const photo = photos[index];
    if (!photo?.base64 || aiLock.current || aiBusyIndex >= 0) return;
    setAiAskIndex(index);
    setAiAskPack(pack);
    setAiPromptView('preview');
    const el = aiPromptRef.current;
    if (el) {
      el.open = true;
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  };

  const askAiForPhoto = async (index, { pack = false, photo: photoOverride, template: tplOverride } = {}) => {
    const photo = photoOverride || photos[index];
    if (!photo?.base64 || aiLock.current || aiBusyIndex >= 0) return;
    aiLock.current = true;
    const tpl = tplOverride || aiTemplate;
    const whenStr = formatWhen(selectedDateTime);
    const localPrompt = receiptPromptFor(selectedTag, input, tpl, whenStr);
    setAiBusyIndex(index);
    setAiAskIndex(-1);
    setAiError('');
    setAiSuggestions([]);
    setAiCopied('');
    setAiLocMsg('');
    setAiStatus(pack ? '已送出全部，辨識中…' : '已送出，辨識中…');
    setAiMeta({ model: '', prompt: localPrompt, photoHash: '', photoIndex: index, submitted: false, tried: [] });
    try {
      const extras = (pack ? photos : [])
        .filter((p) => p && p !== photo && p.base64 && p.base64 !== photo.base64)
        .slice(0, 5);
      const shots = recordToTelegram ? (photos.length ? photos : [photo]).filter((p) => p?.base64) : [];
      const result = await analyzeReceiptPhoto(photo, {
        tag: selectedTag,
        title: input,
        promptTemplate: tpl,
        when: whenStr,
        lat: smartLoc?.lat,
        lng: smartLoc?.lng,
        schema: recordToTelegram ? false : undefined,
        images: extras.map((p) => ({ mimeType: p.type || 'image/jpeg', base64: p.base64 })),
      });
      setAiSuggestions(result.suggestions);
      setAiMeta({
        model: result.model,
        prompt: result.prompt || localPrompt,
        photoHash: result.photoHash,
        photoIndex: index,
        tried: result.tried || [],
        submitted: true,
      });
      if (!result.suggestions.length) setAiError('沒有建議');
      else if (!recordToTelegram) setAiStatus('已回傳');
      if (recordToTelegram) {
        if (!shots.length) {
          setAiError('沒有可推上 Telegram 的照片');
        } else {
          try {
            const life = parseLifePhotoJson(result.text || '');
            const sent = await sendTelegramPhotos({
              photos: shots,
              caption: life.caption,
              topic: life.topic,
              mode: shots.length > 1 ? 'album' : 'individual',
              model: aiModelAnswerLabel(result.model),
              usage: formatTokenUsage(result.usage),
            });
            if (life.caption) {
              setSimpleDescription((cur) => (String(cur || '').trim() ? cur : life.caption));
            }
            const usageBit = formatTokenUsage(result.usage);
            const modelBit = sent?.modelSent
              ? ` · 已另發模型：${aiModelAnswerLabel(result.model)}${usageBit ? ` · ${usageBit}` : ''}`
              : '';
            setAiStatus(`已回傳 · 已推 Telegram · ${life.topic}${modelBit}`);
            setAiTplMsg(`已推 Telegram · ${life.topic}${modelBit}`);
          } catch (err) {
            setAiStatus('已回傳 · Telegram 沒推成');
            setAiError(`記帳建議已回來，Telegram 沒推成：${String(err?.message || err).split('\n')[0].slice(0, 120)}`);
          }
        }
      }
    } catch (err) {
      const submitted = Boolean(err?.submitted) || (err?.tried || []).length > 0 || /逾時/.test(String(err?.message || ''));
      setAiMeta((m) => ({
        ...m,
        model: '',
        prompt: err?.prompt || m.prompt,
        tried: err?.tried || m.tried || [],
        submitted,
      }));
      setAiStatus(submitted ? '已送出，模型沒回' : '未送出');
      setAiError(
        err?.name === 'AbortError' || /逾時/.test(String(err.message || ''))
          ? `逾時（壓縮後 ${formatFileSize(photo.compressedSize || photo.base64?.length || 0)}；Gemini 8s 後改 OpenAI）`
          : String(err.message || 'AI 失敗')
              .split('\n')[0]
              .slice(0, 240)
      );
    } finally {
      aiLock.current = false;
      setAiBusyIndex(-1);
    }
  };

  /** Recognise one photo, loading AI settings first if this page has not read them yet. */
  const recogniseWithConfig = async (index, photo) => {
    setQuickScanMsg('讀取 AI 設定…');
    let tpl = aiTemplate;
    if (!aiTplLoaded || !peekAiPrompt()) {
      tpl = (await fetchAiConfig()) || aiTemplate;
    }
    setQuickScanMsg('辨識中…結果在下方');
    window.setTimeout(() => {
      aiFollowRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 120);
    await askAiForPhoto(index, { photo, template: tpl });
    setQuickScanMsg('');
    window.setTimeout(() => {
      aiFollowRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 120);
  };

  /** Top shortcut: add the photo; crop first (default) or recognise straight away. */
  const quickScanReceipt = async (photo, { crop = true } = {}) => {
    if (!photo?.base64 || aiLock.current || aiBusyIndex >= 0) return;
    const index = photos.length;
    setPhotos((prev) => [...prev, photo]);
    if (crop) {
      setQuickCropIndex(index);
      setEditPhotoIndex(index);
      setQuickScanMsg('拖曳邊框裁掉背景，再按「裁好，辨識」');
      return;
    }
    await recogniseWithConfig(index, photo);
  };

  const copyAiPrompt = async () => {
    const text = formatAiFallbackCopy({ ...aiMeta, error: aiError });
    if (!text) return;
    const ok = await copyText(text);
    setAiCopied(ok ? '已複製 prompt' : '複製失敗');
    window.setTimeout(() => setAiCopied(''), 1600);
  };

  const copyAiCurl = async () => {
    const text = formatAiCurlCopy({
      model: aiMeta.model,
      prompt: aiMeta.prompt,
      error: aiError,
    });
    if (!text) return;
    const ok = await copyText(text);
    setAiCopied(ok ? '已複製 curl' : '複製失敗');
    window.setTimeout(() => setAiCopied(''), 2200);
  };

  const applyExternalPaste = () => {
    const list = parseAiSuggestions(aiPaste);
    if (!list.length) {
      setAiError('找不到 JSON');
      setAiSuggestions([]);
      setAiPicked(null);
      return;
    }
    setAiError('');
    setAiMeta((m) => ({
      ...m,
      model: 'external',
      tried: ['external'],
    }));
    setAiCalAsk(null);
    setAiCopied('');
    if (list.length === 1) {
      setAiSuggestions([]);
      pickAiSuggestion(list[0]);
      return;
    }
    setAiPicked(null);
    setAiSuggestions(list);
  };

  /** Leaving 交通出行: wipe auto fuel/ODO remark before ItemizedDescription remounts */
  const handleSetSelectedTag = useCallback(
    (next) => {
      const nextVal = typeof next === 'function' ? next(selectedTag) : next;
      if (selectedTag === '交通出行' && nextVal !== '交通出行') {
        setRemark('');
        setSimpleDescription('');
      }
      setSelectedTag(nextVal);
    },
    [selectedTag]
  );

  const pickAiSuggestion = (s) => {
    applyAiSuggestion(s, {
      selectedTag,
      setSelectedTag: handleSetSelectedTag,
      setInput,
      setAmount,
      setIsAmountManuallySet,
      setCurrency,
      setSimpleDescription,
      setRemark,
      setMileage,
      setTripInfo,
      setFuelType,
      setFuelPrice,
      setCarPlate,
      setPaymentMethod,
      paymentOptions,
      selectedDateTime,
      setSelectedDateTime,
      setItemizedImport,
    });
    setAiPicked(s);
    setAiLocMsg('');
    setAiCalAsk(null);
    recordAiSuggestion({
      tag: s.tag || selectedTag || '',
      title: s.title || input || '',
      chosen: s,
      count: aiSuggestions.length,
      model: aiMeta.model,
      photoHash: aiMeta.photoHash,
      label: s.label || '',
    });
    setAiSuggestions([]);
    setAiError('');
    const merchant = String(s?.merchant || '').trim();
    const times = resolveSuggestionTimes(s);
    if (times.calendar && times.eventStart && times.eventEnd) {
      setAiCalAsk({
        start: times.eventStart,
        end: times.eventEnd,
        inferredEnd: Boolean(times.inferredEnd),
        title: [s.title || selectedTag, merchant].filter(Boolean).join(' · ') || 'Trip',
        merchant,
        label: s.label || '',
      });
    }
    if (!merchant) return;
    (async () => {
      let here = smartLoc;
      try {
        here = (await resolveForAction()) || smartLoc;
      } catch {
        here = smartLoc;
      }
      const pinned = await pinMerchantIfNearHere({
        merchant,
        address: s.merchant_address || s.address || '',
        here,
      });
      if (!pinned?.ok || !here) return;
      setCachedLocation({
        lat: here.lat,
        lng: here.lng,
        accuracy: here.accuracy ?? null,
        updatedAt: Date.now(),
        label: merchant,
      });
      setAiLocMsg((prev) => {
        const loc = `已存地點 · ${merchant}${pinned.km != null ? ` ${pinned.km.toFixed(1)}km` : ''}`;
        return prev ? `${prev} · ${loc}` : loc;
      });
    })();
  };

  const confirmAiCalendar = async (ok) => {
    const ask = aiCalAsk;
    setAiCalAsk(null);
    if (!ok || !ask?.start) return;
    const start = ask.start instanceof Date ? ask.start : new Date(ask.start);
    const end = ask.inferredEnd
      ? new Date()
      : ask.end instanceof Date
        ? ask.end
        : new Date(ask.end);
    if (end.getTime() <= start.getTime()) return;
    setEventStart(start);
    setEventEnd(end);
    setSelectedDateTime(end);
    try {
      let here = smartLoc;
      try {
        here = (await resolveForAction()) || smartLoc;
      } catch {
        here = smartLoc;
      }
      const result = await enqueueAndSend(
        calendarBlockPayload({
          title: ask.title || 'Trip',
          start,
          end,
          lat: here?.lat ?? null,
          lng: here?.lng ?? null,
          placeName: here ? labelFromCoveringPlace(here) || here.label || '' : '',
          description: [
            'auto populated by 記賬 / AI',
            ask.merchant ? `商家: ${ask.merchant}` : '',
            ask.label ? `label: ${ask.label}` : '',
          ]
            .filter(Boolean)
            .join('\n'),
        })
      );
      const eventId = result?.data?.eventId || '';
      if (eventId) setCalendarEventId(eventId);
      setAiLocMsg((prev) => {
        const cal = result?.sent ? '已寫入行事曆' : '行事曆已暫存';
        return prev ? `${prev} · ${cal}` : cal;
      });
    } catch {
      setAiLocMsg((prev) => (prev ? `${prev} · 行事曆寫入失敗` : '行事曆寫入失敗'));
    }
  };

  const handleCurrencyConversion = (conversion) => {
    setCurrencyConversions((prev) => [...prev, conversion]);
  };
  const handleAmountComplete = () => setIsAmountManuallySet(true);
  const handleItemizedTotalChange = (total) => {
    setItemizedTotal(total || 0);
    if (!isAmountManuallySet && total > 0) setAmount(total.toFixed(2));
  };

  const formatFileSize = (bytes) => {
    if (!bytes) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
  };

  useEffect(() => {
    const applyFromCache = () => {
      setPaymentOptions(transformPaymentOptions(readPaymentOptionsCache({ allowStale: true })));
    };
    applyFromCache();
    ensureAppBootstrap();
    void ensurePaymentOptions({ force: true }).then((map) => {
      if (map && typeof map === 'object') setPaymentOptions(transformPaymentOptions(map));
      else applyFromCache();
    });
    window.addEventListener('paymentOptionsUpdated', applyFromCache);
    const unsub = subscribeAppBootstrap(applyFromCache);
    return () => {
      window.removeEventListener('paymentOptionsUpdated', applyFromCache);
      unsub();
    };
  }, []);

  // sessionStorage POST bridge (Shortcuts / external)
  useEffect(() => {
    const postData = sessionStorage.getItem('expensePostData');
    if (!postData) return;
    try {
      const data = JSON.parse(postData);
      if (data.txt) setInput(data.txt);
      if (data.cat) setSelectedTag(data.cat);
      if (data.tag) setInput(data.tag);
      if (data.amount) setAmount(data.amount.toString());
      if (data.currency) setCurrency(data.currency);
      if (data.remark) {
        setRemark(data.remark);
        setSimpleDescription(data.remark);
      }
      sessionStorage.removeItem('expensePostData');
    } catch (error) {
      console.error('Error parsing POST data:', error);
    }
  }, []);

  // URL quick entry: #/expense?cat=&subcat=&amount=&desc=&timestamp=&start=&end=&paymentmethod=&currency=&latlong=
  useEffect(() => {
    if (!paymentsReady || quickAppliedRef.current) return;
    const draft = parseExpenseQuickDraft(paymentOptions);
    if (!draft.hasQuickKeys) {
      quickAppliedRef.current = true;
      setDraftReady(true);
      return;
    }
    quickAppliedRef.current = true;

    if (draft.cat) setSelectedTag(draft.cat);
    if (draft.subcat) setInput(draft.subcat);
    if (draft.carPlate) setCarPlate(draft.carPlate);
    if (draft.amount) {
      setAmount(draft.amount);
      setIsAmountManuallySet(true);
    }
    if (draft.desc) {
      setRemark(draft.desc);
      setSimpleDescription(draft.desc);
    }
    if (draft.currency) setCurrency(draft.currency);
    if (draft.paymentMethod) setPaymentMethod(draft.paymentMethod);
    if (draft.timestamp) setSelectedDateTime(draft.timestamp);
    else if (draft.eventEnd) setSelectedDateTime(draft.eventEnd);
    if (draft.eventStart && draft.eventEnd) {
      setEventStart(draft.eventStart);
      setEventEnd(draft.eventEnd);
    }
    if (draft.latlong) setCachedLocation(draft.latlong);

    if (draft.paymentUnresolved) {
      const raw = getMergedQueryParams().get('paymentmethod') || getMergedQueryParams().get('payment');
      setOutput(`找不到付款方式「${raw}」，請手動選擇後送出`);
    } else if (draft.readyToSubmit) {
      pendingSilentRef.current = true;
      setSilentPhase('armed');
      setOutput('silent：2 秒後自動送出，3 秒內點擊畫面可取消');
    } else if (draft.silent) {
      setOutput('silent 已啟用，但必填未齊或付款無法解析，請補齊後送出');
    } else {
      setOutput('已帶入 URL 參數，確認後請手動送出（自動送出請加 silent=true）');
    }
    setDraftReady(true);
  }, [paymentsReady, paymentOptions, setCachedLocation]);

  useEffect(() => {
    if (!paymentMethod) return;
    const resolved = resolvePaymentMethod(paymentMethod, paymentOptions);
    if (resolved && resolved !== paymentMethod) setPaymentMethod(resolved);
  }, [paymentMethod, paymentOptions]);

  useEffect(() => () => {
    if (draftSnapRef.current) saveExpenseDraft(draftSnapRef.current);
  }, []);

  useEffect(() => {
    draftSnapRef.current = {
      selectedTag,
      input,
      remark,
      simpleDescription,
      amount,
      currency,
      paymentMethod,
      carPlate,
      mileage,
      tripInfo,
      fuelPrice,
      fuelType,
      taxAddons,
      photos,
      isAmountManuallySet,
      editingId,
      calendarEventId,
      selectedDateTime,
      eventStart,
      eventEnd,
    };
    if (!paymentsReady) return undefined;
    if (!draftReady) {
      setDraftReady(true);
      return undefined;
    }
    if (isSubmitting || silentPhase === 'sending') return undefined;
    const timer = window.setTimeout(() => {
      saveExpenseDraft({
        selectedTag,
        input,
        remark,
        simpleDescription,
        amount,
        currency,
        paymentMethod,
        carPlate,
        mileage,
        tripInfo,
        fuelPrice,
        fuelType,
        taxAddons,
        photos,
        isAmountManuallySet,
        editingId,
        calendarEventId,
        selectedDateTime,
        eventStart,
        eventEnd,
      });
    }, 450);
    return () => window.clearTimeout(timer);
  }, [
    paymentsReady,
    draftReady,
    isSubmitting,
    silentPhase,
    selectedTag,
    input,
    remark,
    simpleDescription,
    amount,
    currency,
    paymentMethod,
    carPlate,
    mileage,
    tripInfo,
    fuelPrice,
    fuelType,
    taxAddons,
    photos,
    isAmountManuallySet,
    editingId,
    calendarEventId,
    selectedDateTime,
    eventStart,
    eventEnd,
  ]);

  const formatDateTime = (date = new Date(), format = 'YMDHIS') => {
    const pad = (num) => num.toString().padStart(2, '0');
    const parts = {
      Y: date.getFullYear(),
      M: pad(date.getMonth() + 1),
      D: pad(date.getDate()),
      H: pad(date.getHours()),
      I: pad(date.getMinutes()),
      S: pad(date.getSeconds()),
    };
    if (format === 'YM') return `${parts.Y}${parts.M}`;
    return `${parts.Y}-${parts.M}-${parts.D} ${parts.H}:${parts.I}:${parts.S}`;
  };

  const expenseTemplate = useMemo(() => {
    if (!selectedTag) return null;
    const query = {
      cat: selectedTag,
      subcat: input || undefined,
      amount: amount || undefined,
      desc: String(simpleDescription || remark || '').replace(/\r?\n/g, '\\n') || undefined,
      paymentmethod: paymentMethod || undefined,
      currency: currency || undefined,
      timestamp: selectedDateTime ? formatDateTime(selectedDateTime) : undefined,
      start: eventStart ? formatDateTime(eventStart) : undefined,
      end: eventEnd ? formatDateTime(eventEnd) : undefined,
    };
    if (smartLoc?.lat != null && smartLoc?.lng != null) {
      query.latlong = `${smartLoc.lat},${smartLoc.lng}`;
    }
    const pageUrl = `${window.location.origin}${window.location.pathname}${hrefFor(ROUTES.EXPENSE, query)}`;
    const gas = new URL(API_ENDPOINTS.GSHEET_SUBMIT);
    gas.searchParams.set('action', 'upsertExpense');
    Object.entries(query).forEach(([k, v]) => {
      if (v != null && v !== '') gas.searchParams.set(k, String(v));
    });
    const token = getStoredAccessHash();
    if (token) gas.searchParams.set('access', token);
    return { pageUrl, gasUrl: gas.toString() };
  }, [
    selectedTag,
    input,
    amount,
    simpleDescription,
    remark,
    paymentMethod,
    currency,
    selectedDateTime,
    eventStart,
    eventEnd,
    smartLoc,
  ]);

  const resetData = () => {
    clearExpenseDraft();
    setInput('');
    setRemark('');
    setAmount('');
    setSelectedTag('');
    setCarPlate('');
    setPaymentMethod('');
    setPhotos([]);
    setMileage('');
    setTripInfo('');
    setSimpleDescription('');
    setIsAmountManuallySet(false);
    setEditingId(null);
    setSelectedDateTime(new Date());
    setEventStart(null);
    setEventEnd(null);
    setTaxAddons([]);
    setAiBusyIndex(-1);
    setAiError('');
    setAiSuggestions([]);
    setAiCopied('');
    setAiLocMsg('');
    setAiMeta({ model: '', prompt: '', photoHash: '', photoIndex: -1 });
    setAiPicked(null);
    setItemizedImport({ key: Date.now(), items: [] });
    setCalendarEventId('');
    setAiCalAsk(null);
    setAiPaste('');
  };

  const fillFromHistory = (entry) => {
    if (!entry) return;
    setEditingId(entry.id ?? entry.timestamp_ms ?? null);
    setInput(entry.title || '');
    const orig =
      entry.amount_original != null && entry.amount_original !== ''
        ? entry.amount_original
        : entry.amount;
    setAmount(orig != null ? String(orig) : '');
    setSelectedTag(entry.tag || '');
    setRemark(entry.remark || '');
    setSimpleDescription(entry.description || entry.remark || '');
    setCurrency(entry.currency || 'MYR');
    setPaymentMethod(
      resolvePaymentMethod(entry.payment_method || '', paymentOptions) ||
        entry.payment_method ||
        ''
    );
    setCarPlate(entry.carPlate || '');
    setMileage(entry.mileage || '');
    setTripInfo(entry.tripInfo || '');
    setFuelPrice(entry.fuelPrice || '');
    setFuelType(entry.fuelType || '');
    setIsAmountManuallySet(true);
    const ts = entry.timestamp_ms || entry.id;
    if (ts) setSelectedDateTime(new Date(Number(ts)));
    const parseExtra = (raw) => {
      if (!raw) return null;
      if (raw instanceof Date && !Number.isNaN(raw.getTime())) return raw;
      const d = new Date(String(raw).replace(' ', 'T'));
      return Number.isNaN(d.getTime()) ? null : d;
    };
    setEventStart(parseExtra(entry.event_start));
    setEventEnd(parseExtra(entry.event_end));
    setOutput('已回填，可修改後再提交（同時間戳會覆蓋更新）');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const resolveGeoUrl = () => {
    if (smartLoc) return toMapsUrl(smartLoc.lat, smartLoc.lng, smartLoc.label || '');
    return mapsUrl || '';
  };

  /** Only focus when user submits with incomplete fields — never chase remark after picks */
  const focusFirstIncomplete = () => {
    if (!selectedTag || !input) {
      focusElement('.tag-collapsed-chip, .tag-container .tag, .manual-tag-input', 80);
      return '請選擇分類／項目';
    }
    if (!amount || amount === '0') {
      if (window.showCalculator) window.showCalculator();
      else focusElement('.amount-triple-amount', 80);
      return '請填入金額';
    }
    if (!paymentMethod) {
      focusElement('.amount-triple-payment', 80);
      return '請選擇付款方式';
    }
    return null;
  };

  const submitData = useCallback(async (opts = {}) => {
    const { signal, deferReset = false } = opts;
    const incomplete = focusFirstIncomplete();
    if (incomplete) {
      setOutput(incomplete);
      return false;
    }

    let loc = smartLoc;
    try {
      loc = (await resolveForAction()) || smartLoc;
    } catch {
      loc = smartLoc;
    }
    const geo = loc ? toMapsUrl(loc.lat, loc.lng, loc.label || '') : resolveGeoUrl();
    if (loc?.label && typeof loc.lat === 'number' && typeof loc.lng === 'number') {
      rememberNamedPoint({ lat: loc.lat, lng: loc.lng, name: loc.label });
    }
    const weekdayNames = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
    // 編輯模式沿用原 id；新筆用當前時間選擇器
    const id = editingId != null ? Number(editingId) : selectedDateTime.getTime();
    const dt = editingId != null ? new Date(Number(editingId)) : selectedDateTime;

    const hasCalendarRange = Boolean(eventStart && eventEnd);

    const contents_for_gsheets = {
      id,
      action: 'upsertExpense',
      timestamp_ms: id,
      timestamp: formatDateTime(dt, 'YMDHIS'),
      yearmonth: formatDateTime(dt, 'YM'),
      day: weekdayNames[dt.getDay()],
      title: input,
      amount: computeFinalAmount(amount, taxAddons),
      amount_input: amount,
      tax_addons: taxAddons,
      tax_tags: formatTaxAddonTags(taxAddons),
      remark,
      description: String(simpleDescription || '').trim(),
      geolocation: geo,
      location_label: loc?.label || '',
      latitude: loc?.lat ?? smartLoc?.lat ?? null,
      longitude: loc?.lng ?? smartLoc?.lng ?? null,
      tag: selectedTag,
      currency,
      payment_method: paymentMethod,
      event_start: eventStart ? formatDateTime(eventStart, 'YMDHIS') : '',
      event_end: eventEnd ? formatDateTime(eventEnd, 'YMDHIS') : '',
      calendar_event_id: calendarEventId || '',
      carPlate,
      mileage,
      tripInfo,
      fuelPrice,
      fuelType,
      photos: photos
        .map((photo) => durablePhotoUrl(photo.uploadedUrl) || photo.base64)
        .filter(Boolean),
      photo_urls: photos.map((photo) => durablePhotoUrl(photo.uploadedUrl)).filter(Boolean),
      ai_suggestion: aiPicked ? JSON.stringify(aiPicked) : '',
    };

    const historyEntry = {
      id,
      timestamp_ms: id,
      title: input,
      amount: computeFinalAmount(amount, taxAddons),
      tag: selectedTag,
      remark,
      description: String(simpleDescription || '').trim(),
      currency,
      payment_method: paymentMethod,
      event_start: eventStart ? formatDateTime(eventStart, 'YMDHIS') : '',
      event_end: eventEnd ? formatDateTime(eventEnd, 'YMDHIS') : '',
      carPlate,
      mileage,
      tripInfo,
      fuelPrice,
      fuelType,
    };

    if (signal?.aborted) {
      setOutput('已取消自動送出，請手動確認後再提交');
      return false;
    }

    setIsSubmitting(true);
    if (!deferReset) {
      setLog(pushExpenseHistory(historyEntry));
      setOutput(editingId != null ? '已加入佇列（更新）…' : '已加入佇列，同步中…');
      resetData();
    } else {
      setOutput('silent：正在送出…');
    }

    try {
      const result = await enqueueAndSend(contents_for_gsheets, { signal });
      if (result.aborted) {
        setOutput('已取消自動送出，請手動確認後再提交');
        return false;
      }
      if (deferReset) {
        setLog(pushExpenseHistory(historyEntry));
        resetData();
      }
      invalidateExpenseSummaryCache(formatDateTime(dt, 'YM'));
      if (selectedTag === '餐饮美食') invalidateEatPlacesCache();
      setOutput(
        result.sent
          ? hasCalendarRange
            ? '已送出 · 已寫入行事曆'
            : '已送出'
          : hasCalendarRange
            ? '已暫存佇列 · 含行事曆'
            : '目前離線或網路異常，已暫存於本機佇列，稍後自動同步'
      );
      return true;
    } catch (error) {
      setOutput(`佇列錯誤: ${error.toString()}`);
      return false;
    } finally {
      setIsSubmitting(false);
    }
  }, [
    editingId,
    selectedDateTime,
    eventStart,
    eventEnd,
    calendarEventId,
    input,
    amount,
    taxAddons,
    remark,
    simpleDescription,
    smartLoc,
    selectedTag,
    currency,
    paymentMethod,
    carPlate,
    mileage,
    tripInfo,
    fuelPrice,
    fuelType,
    photos,
    aiPicked,
    enqueueAndSend,
    mapsUrl,
    resolveForAction,
  ]); // eslint-disable-line react-hooks/exhaustive-deps

  const submitDataRef = useRef(submitData);
  submitDataRef.current = submitData;

  // silent=true: 3s buffer, send at 2s; any click within 3s aborts → manual submit
  useEffect(() => {
    if (!pendingSilentRef.current) return undefined;
    if (!selectedTag || !input || !amount || amount === '0') return undefined;
    if (!paymentMethod) return undefined;

    pendingSilentRef.current = false;
    const ac = new AbortController();
    silentAbortRef.current = ac;
    let cancelled = false;
    let sendTimer = 0;
    let windowTimer = 0;
    const startedAt = Date.now();
    setSilentPhase('armed');
    setSilentRemainMs(3000);

    const tick = window.setInterval(() => {
      const left = Math.max(0, 3000 - (Date.now() - startedAt));
      setSilentRemainMs(left);
    }, 100);

    const cleanupListeners = () => {
      window.clearTimeout(sendTimer);
      window.clearTimeout(windowTimer);
      window.clearInterval(tick);
      document.removeEventListener('pointerdown', onPointer, true);
    };

    const abortSilent = () => {
      if (cancelled) return;
      cancelled = true;
      ac.abort();
      cleanupListeners();
      setSilentPhase('aborted');
      setSilentRemainMs(0);
      setOutput('已取消自動送出，請手動確認後再提交');
    };

    const onPointer = () => {
      abortSilent();
    };

    document.addEventListener('pointerdown', onPointer, true);

    sendTimer = window.setTimeout(async () => {
      if (cancelled || ac.signal.aborted) return;
      setSilentPhase('sending');
      const ok = await submitDataRef.current({ signal: ac.signal, deferReset: true });
      if (cancelled || ac.signal.aborted) {
        setSilentPhase('aborted');
        setOutput('已取消自動送出，請手動確認後再提交');
        return;
      }
      if (ok) {
        setSilentPhase(null);
        clearExpenseQuickQuery();
      } else if (!ac.signal.aborted) {
        setSilentPhase(null);
      }
    }, 2000);

    windowTimer = window.setTimeout(() => {
      document.removeEventListener('pointerdown', onPointer, true);
      window.clearInterval(tick);
      setSilentRemainMs(0);
    }, 3000);

    return () => {
      // Unmount only — do not abort in-flight silent send on dep churn
      cleanupListeners();
    };
  }, [selectedTag, input, amount, paymentMethod]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (silentPhase === 'armed' || silentPhase === 'sending') {
      silentAbortRef.current?.abort();
      setSilentPhase('aborted');
      setSilentRemainMs(0);
      setOutput('已取消自動送出，請手動確認後再提交');
      return;
    }
    await submitData();
  };

  const clearAmountSection = () => {
    setSelectedDateTime(new Date());
    setEventStart(null);
    setEventEnd(null);
    setCurrency('MYR');
    setAmount('');
    setPaymentMethod('');
    setIsAmountManuallySet(false);
    setTaxAddons([]);
  };

  const clearDescriptionSection = () => {
    setRemark('');
    setSimpleDescription('');
    setCarPlate('');
    setMileage('');
    setTripInfo('');
    setFuelPrice('');
    setFuelType('');
    setPhotos([]);
    setItemizedImport({ key: Date.now(), items: [] });
  };

  const clearAllWithConfirm = () => {
    if (!window.confirm('確定要全部清空嗎？分類、金額、備註都會清除。')) return;
    resetData();
    setOutput('');
  };

  const silentSec = Math.ceil(silentRemainMs / 1000);
  const [ledger, setLedger] = useState(ledgerFromLocation);
  const [fromPhoto] = useState(() => Boolean(window.history.state?.fromPhoto));

  useEffect(() => {
    const sync = () => setLedger(ledgerFromLocation());
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);

  useEffect(() => {
    if (!fromPhoto) return undefined;
    let userMoved = false;
    const onUser = () => {
      userMoved = true;
    };
    window.addEventListener('wheel', onUser, { passive: true });
    window.addEventListener('touchmove', onUser, { passive: true });
    const scrollToPrompt = () => {
      if (userMoved) return;
      const el = aiPromptRef.current;
      if (!el) return;
      el.open = true;
      const target = el.querySelector('summary') || el;
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
      target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
    };
    const timers = [60, 320].map((ms) => window.setTimeout(scrollToPrompt, ms));
    return () => {
      timers.forEach((id) => window.clearTimeout(id));
      window.removeEventListener('wheel', onUser);
      window.removeEventListener('touchmove', onUser);
    };
  }, [fromPhoto]);

  const submitSectionRef = useRef(null);
  const [submitOffscreen, setSubmitOffscreen] = useState(false);
  const [submitFromScrollDown, setSubmitFromScrollDown] = useState(false);
  const submitScrollY = useRef(0);
  useEffect(() => {
    const el = submitSectionRef.current;
    if (!el) {
      setSubmitOffscreen(false);
      return undefined;
    }
    const io = new IntersectionObserver(
      ([entry]) => setSubmitOffscreen(!entry.isIntersecting),
      { rootMargin: '0px 0px -72px 0px', threshold: 0.2 }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [ledger]);
  useEffect(() => {
    const onScroll = () => {
      const y = window.scrollY || 0;
      const delta = y - submitScrollY.current;
      if (delta > 10) setSubmitFromScrollDown(true);
      else if (delta < -10) setSubmitFromScrollDown(false);
      submitScrollY.current = y;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  const showSubmitDock = submitFromScrollDown && submitOffscreen && ledger === 'now';
  useEffect(() => {
    document.body.classList.toggle('has-expense-submit-dock', showSubmitDock);
    return () => document.body.classList.remove('has-expense-submit-dock');
  }, [showSubmitDock]);

  const backToPhoto = () => {
    applyHash(hrefFor(ROUTES.PHOTO), { replace: true, state: { fromHome: true } });
  };

  const uncheckExpense = () => {
    if (!window.confirm('要返回拍照記錄嗎？')) return;
    backToPhoto();
  };

  const goLedger = (next) => {
    setLedger(next);
    const hash =
      next === 'scheduled'
        ? '#/expense?tab=scheduled'
        : next === 'summary'
          ? '#/expense?tab=summary'
          : '#/expense';
    applyHash(hash, {
      replace: true,
      state: window.history.state,
    });
  };

  return (
    <PageChrome title="記帳">
      <div className="app-container expense-page">
        <div className="ledger-tabs" role="tablist" aria-label="記帳方式">
          <button
            type="button"
            role="tab"
            aria-selected={ledger === 'now'}
            className={`ledger-tab${ledger === 'now' ? ' is-active' : ''}`}
            onClick={() => goLedger('now')}
          >
            <svg className="ledger-tab-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden>
              <path
                fill="currentColor"
                d="M7 3h10a2 2 0 0 1 2 2v14l-7-3-7 3V5a2 2 0 0 1 2-2zm2 5v2h6V8H9zm0 4v2h6v-2H9z"
              />
            </svg>
            單筆
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={ledger === 'scheduled'}
            className={`ledger-tab${ledger === 'scheduled' ? ' is-active' : ''}`}
            onClick={() => goLedger('scheduled')}
          >
            <svg className="ledger-tab-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden>
              <path
                fill="currentColor"
                d="M12 6V3L8 7l4 4V8c2.76 0 5 2.24 5 5a5 5 0 0 1-8.9 3.1L6.7 17.5A7 7 0 0 0 19 13c0-3.87-3.13-7-7-7zm-7 7c0-1.07.24-2.08.67-3L4.24 8.57A8.96 8.96 0 0 0 3 13a7 7 0 0 0 12.3 4.5l-1.4-1.4A5 5 0 0 1 5 13z"
              />
            </svg>
            排程
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={ledger === 'summary'}
            className={`ledger-tab${ledger === 'summary' ? ' is-active' : ''}`}
            aria-label="報表"
            onClick={() => goLedger('summary')}
          >
            <svg className="ledger-tab-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden>
              <path
                fill="currentColor"
                d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zM9 17H7v-7h2v7zm4 0h-2V7h2v10zm4 0h-2v-4h2v4z"
              />
            </svg>
            報表
          </button>
        </div>

        {ledger === 'scheduled' ? (
          <ObligationsPanel />
        ) : ledger === 'summary' ? (
          <ExpenseSummary />
        ) : (
          <>
        {(silentPhase === 'armed' || silentPhase === 'sending') && (
          <div className="silent-submit-banner" role="status">
            <div className="silent-submit-banner-main">
              {silentPhase === 'sending'
                ? '正在自動送出…點擊畫面可取消'
                : `silent 自動送出倒數 ${silentSec}s（2s 送出）· 點擊畫面取消`}
            </div>
            <button
              type="button"
              className="silent-submit-cancel"
              onClick={() => {
                silentAbortRef.current?.abort();
                setSilentPhase('aborted');
                setSilentRemainMs(0);
                setOutput('已取消自動送出，請手動確認後再提交');
              }}
            >
              取消
            </button>
          </div>
        )}
        <QuickReceiptScan
          onPhoto={quickScanReceipt}
          busy={aiBusyIndex >= 0}
          status={quickScanMsg}
        />
        <div className={`step-section${!(selectedTag && String(input || '').trim()) ? ' is-incomplete' : ''}`}>
          <TagSelector
            input={input}
            setInput={setInput}
            setRemark={setRemark}
            setAmount={setAmount}
            selectedTag={selectedTag}
            setSelectedTag={handleSetSelectedTag}
          />
        </div>

        <div className="step-section amount-block">
          <SectionHead title="時間／金額／付款" onClear={clearAmountSection} />
          <div className="amount-datetime-slot">
            <ExpenseDateTimeRow
              value={selectedDateTime}
              onChange={setSelectedDateTime}
              eventStart={eventStart}
              setEventStart={setEventStart}
              eventEnd={eventEnd}
              setEventEnd={setEventEnd}
            />
          </div>
          <AmountTripleRow
            currency={currency}
            setCurrency={setCurrency}
            amount={amount}
            setAmount={setAmount}
            paymentMethod={paymentMethod}
            setPaymentMethod={setPaymentMethod}
            paymentOptions={paymentOptions}
            onAmountComplete={handleAmountComplete}
            selectedTag={selectedTag}
            input={input}
            carPlate={carPlate}
            setCarPlate={setCarPlate}
          />
          <TaxAddonStrip
            amount={amount}
            addons={taxAddons}
            setAddons={setTaxAddons}
          />
        </div>

        <div className="remark-row">
          <div className="remark-container-wrapper remark-container-wrapper--polished">
            <SectionHead
              title="備註說明"
              onClear={clearDescriptionSection}
              leading={
                <CameraAICapture
                  onPhotoReady={(photoData, meta) => {
                    setPhotos((prev) => {
                      const next = [...prev, photoData];
                      if (meta?.openEditor !== false) setEditPhotoIndex(next.length - 1);
                      return next;
                    });
                  }}
                />
              }
            />
            <details className="ai-photo-prompt" ref={aiPromptRef}>
              <summary>
                <span className="ai-photo-prompt-title">📷 AI prompt</span>
                <span className="ai-photo-prompt-sub">
                  {recordToTelegram ? '記帳＋記錄 · 會推 Telegram' : '只記帳 · 不推 Telegram'}
                </span>
                {aiTemplate !== aiTemplateSaved ? (
                  <span className="ai-photo-prompt-chip">未儲存</span>
                ) : null}
              </summary>
              <div className="ai-prompt-mode">
                <label className="life-photo-check">
                  <input
                    type="checkbox"
                    checked={recordToTelegram}
                    onChange={(e) => {
                      const on = e.target.checked;
                      setRecordToTelegram(on);
                      try {
                        sessionStorage.setItem('lifePhotoRecord', on ? '1' : '0');
                      } catch {
                        /* ignore */
                      }
                    }}
                  />
                  記錄
                </label>
                {fromPhoto ? (
                  <label className="life-photo-check">
                    <input type="checkbox" checked onChange={uncheckExpense} />
                    記賬
                  </label>
                ) : null}
                <span>{recordToTelegram ? '送出時推 Telegram' : '送出時不推 Telegram'}</span>
              </div>
              <label className="ai-model-pick">
                Prompt
                <select value={aiPromptId} onChange={(e) => pickPrompt(e.target.value)}>
                  {shownPrompts.map((row) => (
                    <option key={row.id} value={row.id}>
                      {promptOptionLabel(row)}
                    </option>
                  ))}
                </select>
                {aiPromptManage ? (
                  <button type="button" className="ai-suggest-copy ai-suggest-delete" disabled={!aiPromptId} onClick={deletePrompt}>
                    刪除
                  </button>
                ) : null}
                <button
                  type="button"
                  className={`ai-suggest-copy${aiPromptManage ? ' is-on' : ''}`}
                  aria-expanded={aiPromptManage}
                  title="管理 prompt"
                  onClick={() => setAiPromptManage((open) => !open)}
                >
                  管理
                </button>
              </label>
              {aiPromptManage ? (
                <div className="ai-model-pick">
                  <select value={aiPromptScope} onChange={(e) => setAiPromptScope(e.target.value)} aria-label="新增範圍">
                    <option value="any">通用</option>
                    <option value="cat" disabled={!String(selectedTag || '').trim()}>此分類</option>
                    <option value="sub" disabled={!String(input || '').trim()}>此子分類</option>
                  </select>
                  <button type="button" className="ai-suggest-copy ai-suggest-add" onClick={addPrompt}>
                    新增
                  </button>
                  {promptLibraryWarn(aiPrompts.length) ? (
                    <span className="ai-suggest-hint">{promptLibraryWarn(aiPrompts.length)}</span>
                  ) : null}
                </div>
              ) : null}
              <div className="ai-model-pick">
                模型
                <select value={aiPrefer} onChange={(e) => pickAiModel(e.target.value)}>
                  {aiModels.map((model) => (
                    <option key={`${model.provider}:${model.id}`} value={`${model.provider}:${model.id}`}>
                      {`${model.provider === 'openai' ? 'OpenAI' : model.provider === 'mistral' ? 'Mistral' : 'Gemini'} ${model.label}${model.tier ? ` · ${model.tier}` : ''}`}
                    </option>
                  ))}
                </select>
                <label className="life-photo-check">
                  <input
                    type="checkbox"
                    checked={aiRotate}
                    onChange={(e) => toggleAiRotate(e.target.checked)}
                  />
                  自動輪試
                </label>
                <label className="life-photo-check">
                  <input
                    type="checkbox"
                    checked={aiRememberModel}
                    onChange={(e) => toggleAiRemember(e.target.checked)}
                  />
                  選擇後保存
                </label>
              </div>
              {aiAskIndex >= 0 ? (
                <div className="ai-prompt-send">
                  <span>還沒送出。可先看 Preview 或改 Edit，按送出才會用 token。</span>
                  <button
                    type="button"
                    className="ai-prompt-send-btn"
                    disabled={aiBusyIndex >= 0}
                    onClick={() => askAiForPhoto(aiAskIndex, { pack: aiAskPack })}
                  >
                    {aiBusyIndex >= 0 ? '辨識中…' : '送出'}
                  </button>
                  <button
                    type="button"
                    className="ai-suggest-copy"
                    disabled={aiBusyIndex >= 0}
                    onClick={() => setAiAskIndex(-1)}
                  >
                    取消
                  </button>
                </div>
              ) : null}
              <div className="ai-prompt-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={aiPromptView === 'edit'}
                  className={`ai-prompt-tab${aiPromptView === 'edit' ? ' is-active' : ''}`}
                  onClick={() => setAiPromptView('edit')}
                >
                  Edit
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={aiPromptView === 'preview'}
                  className={`ai-prompt-tab${aiPromptView === 'preview' ? ' is-active' : ''}`}
                  onClick={() => setAiPromptView('preview')}
                >
                  Preview
                </button>
              </div>
              {aiPromptView === 'preview' ? (
                <pre className="ai-prompt-preview">
                  {promptPreview.map((part, index) =>
                    part.kind === 'slot' ? (
                      <mark
                        key={`${part.key}-${index}`}
                        className={`ai-prompt-slot${part.empty ? ' is-empty' : ''}`}
                        title={`{{${part.key}}}`}
                      >
                        {part.text}
                      </mark>
                    ) : (
                      <span key={`t-${index}`}>{part.text}</span>
                    )
                  )}
                </pre>
              ) : (
                <textarea
                  className="ai-suggest-tpl"
                  rows={10}
                  value={aiTemplate}
                  onChange={(e) => setAiTemplate(e.target.value)}
                  spellCheck={false}
                />
              )}
              <div className="ai-suggest-meta">
                <button type="button" className="ai-suggest-copy" disabled={aiTplBusy} onClick={fetchAiConfig}>
                  {aiTplBusy ? '…' : aiTplLoaded ? '重讀設定' : '讀取設定'}
                </button>
                <button
                  type="button"
                  className="ai-suggest-copy"
                  disabled={aiTplBusy}
                  onClick={() => setAiTemplate(DEFAULT_RECEIPT_PROMPT_TEMPLATE)}
                >
                  預設
                </button>
                <button
                  type="button"
                  className="ai-suggest-copy"
                  disabled={aiTplBusy || aiTemplate === aiTemplateSaved}
                  onClick={saveAiTemplate}
                >
                  {aiTplBusy ? '…' : '儲存'}
                </button>
                <button type="button" className="ai-suggest-copy" onClick={copyAiCurl}>
                  {aiCopied === '已複製 curl' ? aiCopied : '複製 curl'}
                </button>
                {aiTplMsg ? <span className="ai-suggest-hint">{aiTplMsg}</span> : null}
              </div>
              <div className="ai-suggest-hint">外部 AI 回傳貼這裡，啰嗦文字會忽略，只讀 JSON</div>
              <textarea
                className="ai-suggest-tpl ai-suggest-paste"
                rows={5}
                value={aiPaste}
                onChange={(e) => setAiPaste(e.target.value)}
                placeholder='{"suggestions":[{...}]}'
                spellCheck={false}
              />
              <div className="ai-suggest-meta">
                <button
                  type="button"
                  className="ai-suggest-copy"
                  disabled={!String(aiPaste || '').trim()}
                  onClick={applyExternalPaste}
                >
                  套用 JSON
                </button>
              </div>
            </details>
            <Remark
              input={input}
              setInput={setInput}
              remark={remark}
              setCarPlate={setCarPlate}
              carPlate={carPlate}
              setRemark={setRemark}
              amount={amount}
              selectedTag={selectedTag}
              onItemizedTotalChange={handleItemizedTotalChange}
              mileage={mileage}
              setMileage={setMileage}
              tripInfo={tripInfo}
              setTripInfo={setTripInfo}
              simpleDescription={simpleDescription}
              setSimpleDescription={setSimpleDescription}
              itemizedImport={itemizedImport}
              hideDescriptionHeader
              onFuelDataChange={({ fuelPrice: fp, fuelType: ft }) => {
                setFuelPrice(fp);
                setFuelType(ft);
              }}
            />

            {currencyConversions.length > 0 && (
              <div className="currency-history">
                <h4>汇率换算记录:</h4>
                {currencyConversions.map((conversion, index) => (
                  <div key={index} className="conversion-record">
                    {conversion.originalAmount} {conversion.from} → {conversion.convertedAmount}{' '}
                    {conversion.to} (汇率: {conversion.rate})
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {photos.length > 0 && (
          <div className="photos-display-row">
            <div className="photo-ai-batch">
              {photos.length > 1 ? (
                <button
                  type="button"
                  className="photo-ai-btn"
                  disabled={aiBusyIndex >= 0}
                  onClick={() => askAiForPhoto(0, { pack: true })}
                >
                  {aiBusyIndex >= 0 ? '辨識中…' : '打包建議'}
                </button>
              ) : null}
              <button
                type="button"
                className="photo-ai-btn"
                disabled={aiBusyIndex >= 0 || !photos.some((p) => p?.base64)}
                onClick={() => reviewAiPrompt(0, photos.length > 1)}
              >
                確認 prompt
              </button>
              {aiStatus ? <span className="photo-ai-status">{aiStatus}</span> : null}
            </div>
            <div className="photos-grid">
              {photos.map((photo, index) => (
                <div
                  key={index}
                  className={`photo-display-item${aiBusyIndex === index ? ' is-ai-busy' : ''}${aiPicked && aiMeta.photoIndex === index ? ' is-ai-picked' : ''}`}
                >
                  <button
                    type="button"
                    className="photo-display-open"
                    onClick={() => setEditPhotoIndex(index)}
                    title="裁切／調壓縮"
                  >
                    <img src={photo.preview} alt={`照片 ${index + 1}`} className="photo-display-img" />
                  </button>
                  <div className="photo-display-info">
                    <span className="photo-display-name">{photo.filename}</span>
                    <span className="photo-display-size">
                      {`送出 ${formatReceiptSize(photo.compressedSize || photo.originalSize)}`}
                      {photo.originalSize
                        ? ` · 原圖 ${formatReceiptSize(photo.originalSize)}`
                        : ''}
                    </span>
                  </div>
                  <div className="photo-display-actions">
                    <button
                      type="button"
                      className="photo-ai-btn"
                      onClick={() => setEditPhotoIndex(index)}
                    >
                      裁切／壓縮
                    </button>
                    <button
                      type="button"
                      className="photo-ai-btn"
                      disabled={aiBusyIndex >= 0 || !photo?.base64}
                      onClick={() => askAiForPhoto(index)}
                    >
                      {aiBusyIndex === index ? '辨識中…' : '建議'}
                    </button>
                  </div>
                  <button
                    type="button"
                    className="photo-display-remove"
                    onClick={() => {
                      const next = photos.filter((_, i) => i !== index);
                      setPhotos(next);
                      if (editPhotoIndex === index) setEditPhotoIndex(-1);
                      else if (editPhotoIndex > index) setEditPhotoIndex((n) => n - 1);
                      if (aiMeta.photoIndex === index) {
                        setAiSuggestions([]);
                        setAiError('');
                        setAiCopied('');
                        setAiMeta({ model: '', prompt: '', photoHash: '', photoIndex: -1 });
                      }
                    }}
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
        {editPhotoIndex >= 0 && photos[editPhotoIndex] ? (
          <ReceiptPhotoEditor
            photo={photos[editPhotoIndex]}
            suggestLabel={quickCropIndex === editPhotoIndex ? '裁好，辨識' : '建議'}
            hint={quickCropIndex === editPhotoIndex ? '拖曳邊框或四角，只留收據，背景越少辨識越準。' : ''}
            onClose={() => {
              setEditPhotoIndex(-1);
              setQuickCropIndex(-1);
              setQuickScanMsg('');
            }}
            onApply={(next) => {
              setPhotos((list) => list.map((p, i) => (i === editPhotoIndex ? next : p)));
              setEditPhotoIndex(-1);
              setQuickCropIndex(-1);
              setQuickScanMsg('');
            }}
            onSuggest={(next) => {
              const index = editPhotoIndex;
              setPhotos((list) => list.map((p, i) => (i === index ? next : p)));
              setEditPhotoIndex(-1);
              setQuickCropIndex(-1);
              recogniseWithConfig(index, next);
            }}
          />
        ) : null}
        {(aiError || aiStatus || aiMeta.prompt || aiSuggestions.length > 0 || aiCalAsk || aiPicked) && (
          <div className="ai-suggest-follow" ref={aiFollowRef}>
            {(aiError || aiStatus || aiMeta.prompt || aiSuggestions.length > 0) && (
              <div className="ai-suggest-panel">
                {aiStatus && !aiError ? <div className="ai-suggest-hint">{aiStatus}</div> : null}
                {aiError ? <div className="ai-suggest-error">{aiError}</div> : null}
                <div className="ai-suggest-meta">
                  {aiBusyIndex >= 0 || aiMeta.model || aiMeta.submitted || aiError ? (
                    <span className="ai-suggest-model">
                      {aiBusyIndex >= 0
                        ? '辨識中…'
                        : aiMeta.model
                          ? aiMeta.tried && aiMeta.tried.length > 1 && aiMeta.tried[0] !== aiMeta.model
                            ? `${aiMeta.model}（備援）`
                            : aiMeta.model
                          : aiMeta.submitted
                            ? 'model 未回傳'
                            : '未送出'}
                    </span>
                  ) : null}
                  {aiMeta.prompt ? (
                    <button type="button" className="ai-suggest-copy" onClick={copyAiPrompt}>
                      {aiCopied === '已複製 prompt' ? aiCopied : '複製 prompt'}
                    </button>
                  ) : null}
                  {aiMeta.prompt || (photos[0] && photos[0].base64) ? (
                    <button type="button" className="ai-suggest-copy" onClick={copyAiCurl}>
                      {aiCopied === '已複製 curl' ? aiCopied : '複製 curl'}
                    </button>
                  ) : null}
                </div>
                {aiError ? (
                  <div className="ai-suggest-hint">
                    Gemini 直連；OpenAI 經 Apps Script 代理（瀏覽器直連會被 CORS 擋）。複製 curl 不含照片。
                  </div>
                ) : null}
                {aiMeta.prompt ? (
                  <details className="ai-suggest-prompt-wrap">
                    <summary>照片辨識 · 實際送出</summary>
                    <pre className="ai-suggest-prompt">{aiMeta.prompt}</pre>
                  </details>
                ) : null}
                {aiSuggestions.length > 0 ? (
                  <>
                    <div className="ai-suggest-head">選一筆填入欄位</div>
                    <div className="ai-suggest-list">
                      {aiSuggestions.map((s, i) => (
                        <button
                          key={i}
                          type="button"
                          className="ai-suggest-card"
                          onClick={() => pickAiSuggestion(s)}
                        >
                          {suggestionSummary(s)}
                          {Array.isArray(s.items) && s.items.length ? (
                            <div className="ai-suggest-items">
                              {s.items
                                .slice(0, 4)
                                .map((it) => it.name)
                                .filter(Boolean)
                                .join('、')}
                              {s.items.length > 4 ? '…' : ''}
                            </div>
                          ) : null}
                        </button>
                      ))}
                    </div>
                  </>
                ) : null}
              </div>
            )}
            {aiCalAsk ? (
              <div className="ai-suggest-ask">
                <div>
                  {aiCalAsk.inferredEnd
                    ? `掃描到開始 ${formatWhen(aiCalAsk.start)}，用現在當結束並寫入行事曆？`
                    : `掃描到 ${formatWhen(aiCalAsk.start)} → ${formatWhen(aiCalAsk.end)}，寫入行事曆？`}
                </div>
                <div className="ai-suggest-ask-actions">
                  <button type="button" className="ai-suggest-copy" onClick={() => confirmAiCalendar(true)}>
                    寫入
                  </button>
                  <button type="button" className="ai-suggest-copy" onClick={() => confirmAiCalendar(false)}>
                    不用
                  </button>
                </div>
              </div>
            ) : null}
            {aiPicked && aiSuggestions.length === 0 && !aiError ? (
              <div className="ai-suggest-picked">
                已套用{aiPicked.label ? ` · ${aiPicked.label}` : ''}
                {aiLocMsg ? ` · ${aiLocMsg}` : ''}
              </div>
            ) : null}
          </div>
        )}

        {editingId != null && (
          <div className="expense-editing-banner">
            編輯模式 · 提交後將覆蓋原紀錄
            <button type="button" className="expense-editing-cancel" onClick={resetData}>
              取消編輯
            </button>
          </div>
        )}
        {hasUnsavedInput && editingId == null && (
          <div className="expense-draft-banner">
            本機暫存 · 關掉或切頁後可繼續 · 全部清空才會丟
          </div>
        )}

        <div className="submit-section submit-section--actions" ref={submitSectionRef}>
          <button type="button" className="submit submit--ghost" onClick={clearAllWithConfirm}>
            全部清空
          </button>
          <button
            type="button"
            className="submit submit--primary"
            onClick={handleSubmit}
            disabled={isSubmitting || !amount || !selectedTag || !input}
          >
            {isSubmitting
              ? '佇列中…'
              : !amount || !selectedTag || !input
                ? !amount
                  ? '請填入金額'
                  : '請先完成分類'
                : editingId != null
                  ? '更新並送出'
                  : '提交'}
          </button>
        </div>
        {showSubmitDock ? (
          <div className="expense-submit-dock">
            <button
              type="button"
              className="submit submit--primary"
              onClick={handleSubmit}
              disabled={isSubmitting || !amount || !selectedTag || !input}
            >
              {isSubmitting
                ? '佇列中…'
                : !amount || !selectedTag || !input
                  ? !amount
                    ? '請填入金額'
                    : '請先完成分類'
                  : editingId != null
                    ? '更新並送出'
                    : '提交'}
            </button>
          </div>
        ) : null}

        <Log
          log={log}
          onSelect={fillFromHistory}
          onClear={() => {
            clearExpenseHistory();
            setLog([]);
          }}
        />
        <Output output={output} />

        {expenseTemplate ? (
          <UrlTemplateBar
            pageUrl={expenseTemplate.pageUrl}
            gasUrl={expenseTemplate.gasUrl}
            pageNote="打開記帳頁並帶入。畫面上是原文，複製出來的是 encoded。"
            gasNote={'Shortcuts 用 Get Contents 打這條才會直接入帳。\\n 會變成換行。驗證碼只在複製的網址裡。'}
          />
        ) : null}

        <div className="expense-footer-meta">
          <span className="expense-version-foot">v{getBuildVersion()}</span>
        </div>
          </>
        )}
        <EntryUrlExamples />
      </div>
    </PageChrome>
  );
}

export default ExpensePage;
