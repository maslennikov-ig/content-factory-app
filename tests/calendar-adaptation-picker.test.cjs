'use strict';
/**
 * «Что публикуем» — the calendar's picker of ready adaptations.
 *
 * `97dq.50`, direction A of the 23.09.2026 canvas: choosing leads to the
 * piece's channel tab with the slot date (`?when=`), never to the old post
 * editor; «Чистый лист» became a quiet «+ Новая заготовка»; rows do not shrink
 * in the scrolling list (the overlap on screenshot B6_2).
 */
const React = require('react');
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/launches' });
for (const key of ['window','document','navigator']) Object.defineProperty(global,key,{configurable:true,value:key==='window'?dom.window:dom.window[key]});
global.self = dom.window;
global.IS_REACT_ACT_ENVIRONMENT = true;
const { render, screen, fireEvent, cleanup, act } = require('@testing-library/react');
const { loadWithMocks } = require('./helpers/load-ts-with-mocks.cjs');
const dayjs = require('dayjs');
const h = React.createElement;
let role, mode, language, editorCalls, requests, closed, selectedDate, pushed, placeOk, placement, placeError, placedCalls;
const channels = ['tg','vk','other'].map(id => ({id,name:`Channel ${id}`,identifier:'telegram',picture:'',type:'social',editor:'normal',time:[]}));
const rows = ['tg','vk'].map((id,i)=>({adaptationId:`a${i}`,pieceId:`piece${i}`,pieceCode:`cnt-0${i}`,title:`Title ${i}`,firstLine:'Text',integrationId:id,postId:`p${i}`,readyAt:'2026-09-08T10:00:00Z'}));
const request = async (url, options) => {
 requests.push({url,options});
 if (url.includes('/place')) return {ok:placeOk,json:async()=>(placeOk?{placement}:placeError?{code:'ADAPTATION_SCHEDULE_INVALID',message:placeError}:{})};
 if (url.includes('ready-adaptations')) {
  if (mode==='error') return {ok:false};
  if (mode==='slots') return {ok:true,json:async()=>({version:'ready-adaptations/v1',items:[
   {...rows[0],slot:{status:'reserved',date:'2030-09-13T06:20:00Z',autopilot:false}},
   {...rows[1],slot:{status:'queued',date:'2030-09-13T06:20:00Z',autopilot:true}},
   {...rows[0],adaptationId:'a7',pieceId:'piece7',title:'Title 7',postId:'p7',slot:{status:'free',date:null,autopilot:false}},
  ]})};
  return {ok:true,json:async()=>({version:'ready-adaptations/v1',items:mode==='empty'?[]:mode==='twins'?[...rows,{...rows[0],adaptationId:'a9',firstLine:'Second version text',postId:'p9'}]:rows})};
 }
 return {ok:true,json:async()=>({})};
};
const mocks = {
 '@contentfactory/helpers/utils/custom.fetch': {useFetch:()=>request},
 '@contentfactory/react/translation/use-interface-language': {useInterfaceLanguage:()=>language},
 '../layout/user.context': {useUser:()=>({role})},
 '../layout/new-modal': {useModals:()=>({})},
 'next/navigation': {useRouter:()=>({push:href=>{pushed.push(href)}})},
 './calendar.context': {useCalendar:()=>({})},
 '../../launches/helpers/use.integration.list': {useIntegrationList:()=>({data:channels})},
 '../../new-launch/compose.modal': {useOpenPostEditor:()=>async input=>{editorCalls.push(input)}},
 '../new-launch/compose.modal': {useOpenPostEditor:()=>async input=>{editorCalls.push(input)}},
 '@contentfactory/react/translation/translated-label': {TranslatedLabel:({label})=>label},
 '@contentfactory/react/translation/get.transation.service.client': {useT:()=>((key,fallback)=>fallback||key)},
 swr: {__esModule:true,default:(key,load)=>{
  const [state,setState]=React.useState({isLoading:!!key});
  const reload=()=>key && load().then(data=>setState({data,isLoading:false})).catch(error=>setState({error,isLoading:false}));
  React.useEffect(()=>{if(mode!=='loading') void reload()},[key]);
  return {...state,mutate:reload};
 }},
};
const { AdaptationPicker }=loadWithMocks('apps/frontend/src/components/launches/adaptation-picker.tsx',mocks);
beforeEach(()=>{role='ADMIN';mode='ready';language='ru';editorCalls=[];requests=[];closed=0;pushed=[];placeOk=true;placeError=null;placedCalls=0;placement={mode:'reserve',status:'reserved',date:selectedDate0().toISOString(),autopilot:false,note:null};selectedDate=dayjs('2030-09-11T15:00:00');});
function selectedDate0(){return dayjs('2030-09-11T15:00:00').toDate();}
// jsdom cannot navigate; the href is what the test reads.
document.addEventListener('click',event=>event.preventDefault());
afterEach(cleanup);
const mount=(extra={})=>render(h(AdaptationPicker,{integrations:channels,date:selectedDate,onClose:()=>{closed++},onPlaced:()=>{placedCalls++},...extra}));

const placeTitle0=async()=>{
 await screen.findByText('Title 0');
 fireEvent.click(screen.getByRole('radio',{name:/Title 0/}));
 await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Поставить на 15:00'}));});
};

test('«Поставить на HH:mm» places the adaptation and the window stays with «Стоит в плане» (97dq.57, 97dq.59 C3 A)',async()=>{
 mount();
 await screen.findByText('Готовые адаптации · 2');
 expect(screen.getByRole('button',{name:'Поставить на 15:00'}).disabled).toBe(true);
 fireEvent.click(screen.getByRole('radio',{name:/Title 0/}));
 expect(screen.getByRole('button',{name:'Поставить на 15:00'}).disabled).toBe(false);
 await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Поставить на 15:00'}));});
 const write=requests.find(item=>item.options && item.options.method==='POST');
 expect(write.url).toBe('/content-intelligence/pieces/piece0/adaptations/a0/place?language=ru');
 expect(new Date(JSON.parse(write.options.body).date).getTime()).toBe(selectedDate.toDate().getTime());
 // The window stays: nothing navigates, nothing closes, the calendar reloads behind it.
 expect(pushed).toHaveLength(0);
 expect(closed).toBe(0);
 expect(placedCalls).toBe(1);
 expect(document.querySelector('[data-picker-placed]').getAttribute('data-picker-placed')).toBe('reserved');
 expect(screen.getByRole('heading',{name:'Стоит в плане'})).toBeTruthy();
 const at=selectedDate.toDate();
 const moment=`${new Intl.DateTimeFormat('ru',{weekday:'short'}).format(at).replace('.','')} 11.09, 15:00`;
 expect(screen.getByText(/cnt-00/).parentElement.textContent).toBe(`cnt-00 · Channel tg · ${moment}`);
 expect(document.querySelector('[data-plan-state]').textContent).toBe('бронь');
 expect(document.querySelector('[data-plan-state]').getAttribute('data-plan-state')).toBe('reserved');
 expect(screen.getByText('Сама не опубликуется: в канале режим «Бронь». Выйдет после вашего «Подтвердить».')).toBeTruthy();
 expect(screen.getByRole('button',{name:'Подсказка: режим плана'})).toBeTruthy();
 // «Открыть и поправить» leads to the channel tab with the slot date, as before.
 fireEvent.click(screen.getByRole('button',{name:'Открыть и поправить'}));
 expect(pushed).toHaveLength(1);
 const url=new URL(pushed[0],'http://localhost');
 expect(url.pathname).toBe('/content/pieces/piece0');
 expect(url.searchParams.get('tab')).toBe('tg');
 expect(new Date(url.searchParams.get('when')).getTime()).toBe(selectedDate.toDate().getTime());
 expect(closed).toBe(1);
 expect(editorCalls).toHaveLength(0);
});

test('autopilot: «Стоит в очереди», pill «автопилот», «Выйдет сама в это время.»; «Готово» closes',async()=>{
 placement={...placement,mode:'autopilot',status:'queued',autopilot:true};
 mount();await placeTitle0();
 expect(screen.getByRole('heading',{name:'Стоит в очереди'})).toBeTruthy();
 expect(document.querySelector('[data-plan-state]').textContent).toBe('автопилот');
 expect(screen.getByText('Выйдет сама в это время.')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Готово'}));
 expect(closed).toBe(1);expect(pushed).toHaveLength(0);
});

test('a refused autopilot stays a reserve and the window shows the plan note instead of the mode line',async()=>{
 placement={...placement,mode:'autopilot',status:'reserved',note:'Площадка не приняла пост: нет картинки.'};
 mount();await placeTitle0();
 expect(screen.getByRole('heading',{name:'Стоит в плане'})).toBeTruthy();
 expect(document.querySelector('[data-picker-plan-note]').textContent).toBe('Площадка не приняла пост: нет картинки.');
 expect(document.querySelector('[data-picker-explain]')).toBeNull();
});

test('«Без плана»: a draft with this time, and «Выбрать другую» returns to the list',async()=>{
 placement={...placement,mode:'draft',status:'draft'};
 mount();await placeTitle0();
 expect(screen.getByRole('heading',{name:'Стоит в календаре'})).toBeTruthy();
 expect(document.querySelector('[data-plan-state]').textContent).toBe('без плана');
 fireEvent.click(screen.getByRole('button',{name:'Выбрать другую'}));
 await screen.findByText('Готовые адаптации · 2');
 expect(screen.getByRole('button',{name:'Поставить на 15:00'}).disabled).toBe(true);
 expect(closed).toBe(0);
});

test('a refusal with the server’s own words shows them inline',async()=>{
 placeOk=false;placeError='Площадка не примет пост: слишком длинный текст.';
 mount();await placeTitle0();
 expect(screen.getByRole('alert').textContent).toBe('Площадка не примет пост: слишком длинный текст.');
 expect(document.querySelector('[data-picker-placed]')).toBeNull();
 expect(placedCalls).toBe(0);
});

test('English success words are complete',async()=>{
 language='en';placement={...placement,mode:'autopilot',status:'queued',autopilot:true};
 mount();await screen.findByText('Title 0');
 fireEvent.click(screen.getByRole('radio',{name:/Title 0/}));
 await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Place at 15:00'}));});
 expect(screen.getByRole('heading',{name:'Queued'})).toBeTruthy();
 for (const name of ['Choose another','Open and edit','Done']) expect(screen.getByRole('button',{name})).toBeTruthy();
});

test('a refused placement stays in the window with words and navigates nowhere',async()=>{
 placeOk=false;mount();
 await screen.findByText('Title 0');
 fireEvent.click(screen.getByRole('radio',{name:/Title 0/}));
 await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Поставить на 15:00'}));});
 expect(screen.getByRole('alert').textContent).toContain('Не удалось поставить адаптацию');
 expect(pushed).toHaveLength(0);
 expect(closed).toBe(0);
});

test('rows say where the adaptation stands: planned and queued with their time, a draft without one is free (97dq.57)',async()=>{
 mode='slots';mount();
 await screen.findByText('Title 0');
 const slots=[...document.querySelectorAll('[data-picker-slot]')].map(el=>[el.getAttribute('data-picker-slot'),el.textContent]);
 const at=new Date('2030-09-13T06:20:00Z');
 const two=v=>String(v).padStart(2,'0');
 const moment=`${new Intl.DateTimeFormat('ru',{weekday:'short'}).format(at).replace('.','')} ${two(at.getDate())}.${two(at.getMonth()+1)} ${two(at.getHours())}:${two(at.getMinutes())}`;
 expect(slots).toEqual([
  ['reserved',`в плане · ${moment}`],
  ['queued',`в очереди · ${moment} · автопилот`],
  ['free','свободна'],
 ]);
});

test('rows: one-line title, caption «cnt-… · канал · готово DD.MM», and rows never shrink in the scrolling list',async()=>{
 mount();
 await screen.findByText('Title 0');
 const radios=screen.getAllByRole('radio').filter(el=>el.textContent.includes('cnt-'));
 expect(radios).toHaveLength(2);
 for (const radio of radios) expect(radio.className).toContain('shrink-0');
 expect(radios[0].textContent).toContain('cnt-00 · Channel tg · готово 08.09');
 expect(screen.getByText('Title 0').className).toContain('truncate');
 expect(screen.queryByText(/окне поста/)).toBeNull();
});

test('without a date the primary reads «Выбрать» and leads to the tab without `when`',async()=>{
 mount({date:undefined});
 await screen.findByText('Title 0');
 expect(screen.getByText('Дата не выбрана')).toBeTruthy();
 fireEvent.click(screen.getByRole('radio',{name:/Title 1/}));
 const href=screen.getByRole('link',{name:'Выбрать'}).getAttribute('href');
 expect(href).toBe('/content/pieces/piece1?tab=vk');
});

const SEARCH='Поиск: заголовок, код cnt- или канал';
const channelSelect=()=>screen.getByRole('combobox',{name:'Канал'});

test('search and channel selection restrict rows and clear stale selection',async()=>{
 mount(); await screen.findByText('Title 0');
 fireEvent.click(screen.getByRole('radio',{name:/Title 0/}));
 fireEvent.change(screen.getByLabelText(SEARCH),{target:{value:'Channel vk'}});
 expect(screen.queryByText('Title 0')).toBeNull();
 expect(screen.getByText('Title 1')).toBeTruthy();
 expect(screen.getByRole('button',{name:'Поставить на 15:00'}).disabled).toBe(true);
 fireEvent.change(screen.getByLabelText(SEARCH),{target:{value:''}});
 fireEvent.change(channelSelect(),{target:{value:'tg'}});
 expect(screen.queryByText('Title 1')).toBeNull();
});

/* `97dq.72` (thirteenth walk B3). */
test('search ignores case and spaces and matches the cnt- code and the channel name',async()=>{
 mount(); await screen.findByText('Title 0');
 for (const [needle,found,gone] of [['CNT 01','Title 1','Title 0'],['cnt-00','Title 0','Title 1'],['channel   TG','Title 0','Title 1'],['title1','Title 1','Title 0']]) {
  fireEvent.change(screen.getByLabelText(SEARCH),{target:{value:needle}});
  expect({needle,found:!!screen.queryByText(found),gone:!!screen.queryByText(gone)}).toEqual({needle,found:true,gone:false});
 }
});

test('the state filter counts free, planned and queued rows and narrows the list',async()=>{
 mode='slots';mount();
 await screen.findByText('Title 7');
 const names=screen.getAllByRole('radio').filter(el=>!el.textContent.includes('cnt-')).map(el=>el.textContent);
 expect(names).toEqual(['Все · 3','Свободные · 1','В плане · 1','В очереди · 1']);
 fireEvent.click(screen.getByRole('radio',{name:'В очереди · 1'}));
 expect(screen.getByText('Готовые адаптации · 1')).toBeTruthy();
 expect([...document.querySelectorAll('[data-picker-slot]')].map(el=>el.getAttribute('data-picker-slot'))).toEqual(['queued']);
 // Counts follow the channel: «Channel vk» holds only the queued one.
 fireEvent.change(channelSelect(),{target:{value:'vk'}});
 expect(screen.getByRole('radio',{name:'Свободные · 0'})).toBeTruthy();
 expect(screen.getByRole('radio',{name:'В очереди · 1'}).getAttribute('aria-checked')).toBe('true');
 // Both filters carry their «?».
 expect(screen.getByRole('button',{name:'Подсказка: канал'})).toBeTruthy();
 expect(screen.getByRole('button',{name:'Подсказка: состояние адаптации'})).toBeTruthy();
});

test('one channel handed in twice (a post and a slot at one time) is one option and one set of rows',async()=>{
 mount({integrations:[channels[0],channels[0],channels[1]]});
 await screen.findByText('Title 0');
 const options=[...channelSelect().querySelectorAll('option')].map(el=>el.textContent);
 expect(options).toEqual(['Все каналы','Channel tg','Channel vk']);
 expect(screen.getAllByText('Title 0')).toHaveLength(1);
});

test('the channel name gives way, the state never does: truncated name, full on hover and focus',async()=>{
 const long='Тестовая группа Content Factory с очень длинным названием канала';
 mode='slots';mount({integrations:channels.map(one=>one.id==='tg'?{...one,name:long}:one)});
 await screen.findByText('Title 0');
 const name=document.querySelector('[data-picker-channel-name]');
 expect(name.getAttribute('title')).toBe(long);
 expect(name.className).toContain('truncate');
 expect(name.className).toContain('group-focus-visible:whitespace-normal');
 for (const slot of document.querySelectorAll('[data-picker-slot]')) expect(slot.className).toContain('whitespace-nowrap');
 expect(document.querySelector('.overflow-x-auto')).toBeNull();
});

test('«+ Новая заготовка» replaces the blank page and links to the brief tab',async()=>{
 mode='empty';mount({initialChannel:'vk'});
 const link=await screen.findByRole('link',{name:'В контент →'});expect(link.getAttribute('href')).toBe('/content');
 expect(screen.queryByText('Чистый лист')).toBeNull();
 expect(screen.queryByText('пост без конвейера')).toBeNull();
 const fresh=screen.getByRole('link',{name:'Новый черновик'});
 expect(fresh.getAttribute('href')).toBe('/content?tab=brief');
 fireEvent.click(fresh);expect(closed).toBe(1);expect(editorCalls).toHaveLength(0);
});

test('no channels: the picker points to Channels',async()=>{
 mode='empty';mount({date:undefined,integrations:[]});await screen.findByText('Готовых адаптаций пока нет');
 expect(screen.getByRole('link',{name:'Все каналы →'}).getAttribute('href')).toBe('/channels');
});

test('read-only role neither fetches nor offers a new piece',()=>{
 role='USER';mount();expect(screen.getByText('Планирование доступно редактору рабочего пространства.')).toBeTruthy();
 expect(requests).toHaveLength(0);expect(screen.getByRole('link',{name:'Новый черновик'}).getAttribute('aria-disabled')).toBe('true');
});

test('loading and recoverable error states',async()=>{
 mode='loading';const view=mount();expect(screen.getByText('Загружаем адаптации')).toBeTruthy();view.unmount();
 mode='error';mount();await screen.findByText('Не удалось загрузить адаптации');mode='ready';fireEvent.click(screen.getByRole('button',{name:'Повторить'}));await screen.findByText('Title 0');
});

test('English labels are complete and mobile footer wraps',async()=>{
 language='en';const {container}=mount();await screen.findByText('Ready adaptations · 2');
 expect(screen.getByRole('link',{name:'New piece'})).toBeTruthy();
 expect(screen.getByRole('button',{name:'Place at 15:00'})).toBeTruthy();
 expect(container.querySelector('.flex-wrap')).toBeTruthy();expect(container.querySelector('.overflow-x-auto')).toBeNull();
 expect(screen.getByRole('combobox',{name:'Channel'})).toBeTruthy();
 expect(screen.getByRole('radio',{name:'Queued · 0'})).toBeTruthy();
});

test('preview shows only authenticated piece provenance and does not leak it into public request',async()=>{
 const {PostPreviewDialog}=loadWithMocks('apps/frontend/src/components/preview/post.preview.dialog.tsx',{
  ...mocks,
  '@contentfactory/frontend/components/ui/layers':{Dialog:({children,footer})=>h('div',null,children,footer)},
  '@contentfactory/frontend/components/preview/post.preview':{PostPreview:()=>h('div',null,'preview')},
  swr:{__esModule:true,default:()=>({data:[{id:'p0'}],isLoading:false})},
 });
 const view=render(h(PostPreviewDialog,{open:true,onClose:()=>{},postId:'p0',piece:{id:'piece/0',code:'cnt-06',title:'Title'},commentsHref:'/comments?integrationId=tg&externalPostId=external%2Fpost'}));
 expect(screen.getByText(/из черновика cnt-06/)).toBeTruthy();
 expect(screen.getByRole('link',{name:'открыть →'}).getAttribute('href')).toBe('/content/pieces/piece%2F0');
 expect(screen.getByRole('link',{name:'Comments'}).getAttribute('href')).toBe('/comments?integrationId=tg&externalPostId=external%2Fpost');
 view.rerender(h(PostPreviewDialog,{open:true,onClose:()=>{},postId:'p0',piece:null}));
 expect(screen.queryByRole('link',{name:'открыть →'})).toBeNull();
 expect(screen.queryByRole('link',{name:'Comments'})).toBeNull();
});

/*
  Twelfth stand walk (23.09.2026): the slot's channel was not preselected,
  two adaptations of one piece to one channel looked like one duplicated row,
  and a channel without a picture drew the white placeholder disc.
*/
test('the slot channel is preselected; a channel with nothing ready falls back to «Все каналы»',async()=>{
 const view=mount({initialChannel:'vk'});
 await screen.findByText('Title 1');
 expect(screen.queryByText('Title 0')).toBeNull();
 expect(channelSelect().value).toBe('vk');
 view.unmount();
 mount({initialChannel:'other'});
 await screen.findByText('Title 0');
 expect(screen.getByText('Title 1')).toBeTruthy();
 expect(channelSelect().value).toBe('');
});

test('two adaptations of one piece to one channel are named by their own text',async()=>{
 mode='twins';mount();
 await screen.findByText('Second version text');
 expect(screen.getByText('Готовые адаптации · 3').className).toContain('whitespace-nowrap');
 expect(screen.queryByText('Title 0')).toBeNull();
 expect(screen.getAllByText('Text')).toHaveLength(1);
 expect(screen.getByText('Title 1')).toBeTruthy();
});

test('a channel with the placeholder picture shows its two-letter mark, not the white disc',async()=>{
 mount({integrations:channels.map(one=>({...one,picture:'/no-picture.jpg'}))});
 await screen.findByText('Title 0');
 expect(document.querySelector('img[src="/no-picture.jpg"]')).toBeNull();
 expect(screen.getAllByText('CT').length).toBeGreaterThan(0);
});

// 2q28.20: a reservation is confirmed with «Подтвердить» on the piece page —
// the channel card, the calendar legend and the placed-post note all name
// that one verb. «Запланировать» stays only for a plain draft.
test('a reservation has one verb everywhere it is explained', () => {
 const fs=require('node:fs');
 const path=require('node:path');
 const read=(file)=>fs.readFileSync(path.resolve(__dirname,'..',file),'utf8');
 const calendar=read('apps/frontend/src/components/launches/calendar-planning.copy.ts');
 const card=read('apps/frontend/src/components/content-intelligence/intake/channel-plan-mode.tsx');
 for (const source of [calendar,card]) {
  expect(source).not.toMatch(/(в плане|Бронь)[^'\n]*после «Запланировать»/);
  expect(source).not.toMatch(/(planned|Reserve)[^'\n]*after “Schedule”/);
 }
 expect(calendar).toContain('пост выйдет после вашего «Подтвердить»');
 expect(calendar).toContain('goes out after your “Confirm”');
 expect(card).toContain('Выйдет после вашего «Подтвердить».');
});
