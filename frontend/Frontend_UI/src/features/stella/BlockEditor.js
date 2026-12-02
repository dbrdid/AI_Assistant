import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Keyboard, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { randomUUID } from 'expo-crypto';
import { SheetModal } from '../../shared/components/Motion';
import Icon from '../../shared/components/Icon';
import { inputColors, palette as c, styles as s } from './theme';
import { previewOrder } from './aiPending.mjs';
import { addSection, blockBreaks, deleteSection, duplicateSection, insertBlock, moveBlock, moveInSections, moveSection, splitBlock, tableRows, toggleSectionBreak, MAX_BLOCKS } from '../../../../../backend/local/src/document-blocks.mjs';

export const BLOCK_TYPES = [['paragraph','텍스트','file'],['heading','제목','type'],['bullet','목록','list'],['task','체크리스트','checkSquare'],['table','표','grid']];
// Block bodies by type. To add a type, add it to BLOCK_TYPES and register a marker, text style or body here.
// Defined at module level so re-renders keep each TextInput mounted (and focused).
function TableBody({block,index,ctx}) {
  const {disabled,askAI,setActive,setTable}=ctx;
  return <ScrollView horizontal showsHorizontalScrollIndicator={false}><View style={{borderTopWidth:1,borderLeftWidth:1,borderColor:c.line}}>{block.rows.map((row,r)=><View key={r} style={{flexDirection:'row'}}>{row.map((cell,col)=><Pressable key={col} accessibilityRole="button" accessibilityLabel={`표 ${index+1}, ${r+1}행 ${col+1}열: ${cell||'빈 셀'}`} disabled={disabled} onLongPress={askAI&&(()=>askAI(index))} delayLongPress={450} onPress={()=>{setActive(block.id);setTable({block:{...block,rows:tableRows(block.rows)},new:false});}} style={{width:140,minHeight:44,borderRightWidth:1,borderBottomWidth:1,borderColor:c.line,padding:10}}><Text style={{color:c.text,fontSize:14}}>{cell||' '}</Text></Pressable>)}</View>)}</View></ScrollView>;
}
const MARKERS = {
  task: ({block,index,ctx}) => <Pressable accessibilityRole="checkbox" accessibilityLabel={`블록 ${index+1} 할 일 완료`} accessibilityState={{checked:block.checked}} aria-checked={block.checked} disabled={ctx.disabled} onPress={()=>ctx.update(block.id,{checked:!block.checked})} style={{minWidth:28,minHeight:44,justifyContent:'center'}}><Icon name={block.checked?'checkSquare':'square'} size={19} color={c.muted}/></Pressable>,
  bullet: () => <Text style={{color:c.muted,lineHeight:30}}>•</Text>,
};
const TEXT_STYLES = { heading: {fontSize:24,fontWeight:'600',lineHeight:34,paddingVertical:5} };
const BODY_TEXT = {fontSize:16,fontWeight:'400',lineHeight:28,paddingVertical:8};
function TextBody({block,index,ctx}) {
  const {disabled,inputs,holdStart,holdEnd,setActive,changeText,skipSplit,closePicker,selections,splitAt}=ctx;
  const Marker=MARKERS[block.type];
  return <View style={{flexDirection:'row',gap:8,alignItems:'center'}}>
    {Marker?<Marker block={block} index={index} ctx={ctx}/>:null}
    <TextInput {...inputColors} numberOfLines={1} rows={1} onContentSizeChange={event=>{const height=event.nativeEvent.contentSize?.height;if(height && Platform.OS!=='web')inputs.current.get(block.id)?.setNativeProps?.({style:{height:Math.max(44,height)}});}} ref={input=>{if(input)inputs.current.set(block.id,input);else inputs.current.delete(block.id);}} accessibilityLabel={`블록 ${index+1} 내용`} editable={!disabled} onPressIn={()=>holdStart(index)} onPressOut={holdEnd} onFocus={()=>setActive(block.id)} value={block.text} onChangeText={text=>changeText(block,text)} onSelectionChange={event=>selections.current.set(block.id,event.nativeEvent.selection)} {...(Platform.OS!=='web'?{submitBehavior:'submit',returnKeyType:'none',onSubmitEditing:event=>splitAt(block,event.nativeEvent.text)}:{})} onKeyPress={event=>{if(event.nativeEvent.key==='Enter')skipSplit.current=!!(event.shiftKey||event.nativeEvent.shiftKey);if(event.nativeEvent.key==='Escape')closePicker();if(event.nativeEvent.key==='Backspace'&&block.text==='')ctx.removeEmpty(block);}} multiline scrollEnabled={false} placeholder={index===0?'내용을 입력하세요...':block.id!==ctx.active?'빈 블록':''} placeholderTextColor={c.subtle} style={{flex:1,padding:0,...(Platform.OS==='web'?{fieldSizing:'content'}:{}),minHeight:44,color:block.checked?c.muted:c.text,textDecorationLine:block.checked?'line-through':'none',...(TEXT_STYLES[block.type]??BODY_TEXT),textAlignVertical:'center'}}/>
  </View>;
}
const BODIES = { table: TableBody };
const NO_PENDING = new Map();
const BlockEditor = forwardRef(function BlockEditor({ blocks, onChange, disabled, onAskAI, pending = NO_PENDING, onDecide, showInlineControls = false, onCanEditBlock }, ref) {
  const [picker,setPicker] = useState(null), [active,setActive] = useState(null), [table,setTable] = useState(null), [error,setError] = useState(''), [drop,setDrop] = useState(null);
  const inputs=useRef(new Map()), dragging=useRef(null), skipSplit=useRef(false), selections=useRef(new Map()), lastEnter=useRef({id:null,at:0}), dragMoved=useRef(false), holdTimer=useRef(null);
  const askAI=disabled||!onAskAI?undefined:index=>{clearTimeout(holdTimer.current);dragging.current=null;setDrop(null);if(blocks[index]&&!pending.has(blocks[index].id))onAskAI(blocks[index],index);};
  // A TextInput has no onLongPress: hold ~450 ms without typing or lifting the finger.
  function holdStart(index){if(!askAI)return;clearTimeout(holdTimer.current);holdTimer.current=setTimeout(()=>askAI(index),450);}
  function holdEnd(){clearTimeout(holdTimer.current);}
  useEffect(()=>holdEnd,[]);
  const pendingFocus=useRef(null), pendingCaretEnd=useRef(false);
  // 닫히는 동안에도 마지막 메뉴 내용을 그대로 그려, 시트가 줄어들며 튀지 않고 그대로 내려가게
  const lastPicker=useRef(null); if(picker)lastPicker.current=picker; const shown=picker??lastPicker.current;
  function focusPending(){const id=pendingFocus.current,input=inputs.current.get(id);if(input){input.focus();if(pendingCaretEnd.current){const length=String(blocks.find(item=>item.id===id)?.text??'').length;setTimeout(()=>input.setSelection?.(length,length),0);pendingCaretEnd.current=false;}pendingFocus.current=null;}}
  // Android는 블록 순서가 바뀌는 동안 포커스를 첫 입력란(문서 제목)으로 넘기므로, 배치가 끝난 다음 프레임에 다시 맞춘다.
  useEffect(()=>{if(picker||table)return;const frame=requestAnimationFrame(focusPending);return()=>cancelAnimationFrame(frame);},[blocks]);
  const selected=blocks.find(block=>block.id===active) ?? blocks[0];
  const [sectionSel, setSectionSel] = useState(null);
  const sectionKey = block => block.type === 'table' ? null : block.groupId ?? block.id;
  const sectionBlocks = sectionSel ? blocks.filter(block => sectionKey(block) === sectionSel) : [];
  useEffect(() => { if (sectionSel && !sectionBlocks.length) setSectionSel(null); }, [sectionSel, sectionBlocks.length]);   // 고른 문단이 사라지면 선택을 푼다
  const canEditBlock = !disabled && (sectionBlocks.length > 0 ? !sectionBlocks.some(block => pending.has(block.id)) : Boolean(selected) && !pending.has(selected.id));
  useEffect(() => { onCanEditBlock?.(canEditBlock); }, [canEditBlock, onCanEditBlock]);
  useImperativeHandle(ref, () => ({
    add: () => { if (!disabled && blocks.length < MAX_BLOCKS) openAfterKeyboard({ new: true, after: selected?.id }); },
    format: () => { if (canEditBlock) openAfterKeyboard({ id: selected.id }); },
    applyType: (type, adding) => {
      if (!adding && sectionBlocks.length && canEditBlock) {
        // 문단 전체: 모든 문장에 적용, 이미 모두 그 종류면 일반 문장으로
        const next = sectionBlocks.every(block => block.type === type) ? 'paragraph' : type;
        if (type !== 'table') commit(blocks.map(block => sectionKey(block) === sectionSel ? { ...block, type: next, checked: next === 'task' && block.checked } : block));
        return;
      }
      if (adding ? !disabled && blocks.length < MAX_BLOCKS : canEditBlock) {
        choose(type, adding ? { new: true, after: (sectionBlocks.at(-1) ?? selected)?.id, section: true } : { id: selected.id });
      }
    },
    askSelected: () => { if (canEditBlock) askAI?.(blocks.indexOf(selected)); },
    // 키보드 위 도구줄에서 선택한 블록을 바로 옮기고 복제하고 지운다(메뉴 시트 없이).
    act: (name) => { if (!canEditBlock) return;
      if (sectionBlocks.length) {
        const first = sectionBlocks[0].id;
        try {
          if (name === 'up' || name === 'down') commit(moveSection(blocks, first, name === 'up' ? -1 : 1));
          else if (name === 'duplicate') commit(duplicateSection(blocks, first, randomUUID, randomUUID()));
          else if (name === 'delete') { commit(deleteSection(blocks, first)); setSectionSel(null); }
          else if (name === 'section') commit(toggleSectionBreak(blocks, first, randomUUID()));
        } catch (e) { setError(e.message); }
        return;
      }
      const id = selected.id; if (name === 'up') move(-1, id); else if (name === 'down') move(1, id); else if (name === 'duplicate') duplicate(id); else if (name === 'delete') deleteSelected(id); else if (name === 'section') { pendingFocus.current = id; commit(toggleSectionBreak(blocks, id, randomUUID())); } },
  }));
  function commit(next){if(disabled||JSON.stringify(next)===JSON.stringify(blocks))return;try{onChange(next);setError('');}catch(e){setError(e.message);}}
  function update(id,patch){commit(blocks.map(block=>block.id===id?{...block,...patch}:block));}
  function closePicker(){setPicker(null);}
  function openAfterKeyboard(next){
    if(!Keyboard.isVisible?.())return setPicker(next);
    const sub=Keyboard.addListener('keyboardDidHide',()=>{sub.remove();clearTimeout(timer);setPicker(next);});
    const timer=setTimeout(()=>{sub.remove();setPicker(next);},400);
    Keyboard.dismiss();
  }
  function changeText(block,text){
    holdEnd();
    if(disabled)return;
    if(text==='/'){update(block.id,{text});setPicker({id:block.id});return;}
    const parts=skipSplit.current?null:blockBreaks(block.text,text);
    const typedEnter=parts&&text.length===block.text.length+1;
    if(typedEnter&&lastEnter.current.id===block.id&&Date.now()-lastEnter.current.at<500)return;
    if(typedEnter)lastEnter.current={id:block.id,at:Date.now()};
    skipSplit.current=false;
    try{if(parts){const at=blocks.findIndex(item=>item.id===block.id);const pasted=text.length-String(block.text).length>1,shared=block.groupId??randomUUID();const next=splitBlock(blocks,block.id,text,randomUUID,parts).map((item,i)=>i<at||i>=at+parts.length?item:{...item,groupId:pasted?(i===at?block.groupId:randomUUID()):shared});pendingFocus.current=next[at+1]?.id;commit(next);}else update(block.id,{text});}catch(e){setError(e.message);}
  }
  function removeEmpty(block){
    if(disabled||block.text!==''||blocks.length<2||pending.has(block.id))return;
    const at=blocks.findIndex(item=>item.id===block.id),target=blocks[at-1]??blocks[at+1];
    if(!target)return;
    pendingFocus.current=target.id;pendingCaretEnd.current=true;setActive(target.id);
    commit(blocks.filter(item=>item.id!==block.id));
  }
  function splitAt(block,typed){
    if(disabled||(lastEnter.current.id===block.id&&Date.now()-lastEnter.current.at<500))return;
    lastEnter.current={id:block.id,at:Date.now()};
    const text=typed??block.text, sel=selections.current.get(block.id), start=Math.min(sel?.start??text.length,text.length), end=Math.min(Math.max(sel?.end??start,start),text.length);
    try{const at=blocks.findIndex(item=>item.id===block.id),shared=block.groupId??randomUUID();const next=splitBlock(blocks,block.id,text,randomUUID,[text.slice(0,start),text.slice(end)]).map((item,i)=>i===at||i===at+1?{...item,groupId:shared}:item);const created=next[at+1]?.id;pendingFocus.current=created;setActive(created);commit(next);}catch(e){setError(e.message);}
  }
  function choose(type, target = picker){
    if(disabled||!target)return;
    const existing=blocks.find(block=>block.id===target.id);
    if (target.new ? blocks.length >= MAX_BLOCKS : !existing || pending.has(existing.id)) return;
    if (!target.new && type === existing.type && type !== 'table' && existing.text !== '/') {
      // 이미 그 종류인 블록에서 다시 누르면 일반 문장으로 되돌린다
      if (type === 'paragraph') { closePicker(); return; }
      type = 'paragraph';
    }
    const block=existing?{...existing,type,text:existing.text==='/'?'':existing.text}:{id:randomUUID(),type,text:'',checked:false};
    if(type==='table'){
      const rows=existing?.type==='table'?existing.rows:[[block.text,''],['','']];
      Keyboard.dismiss();
      setTable({block:{...block,text:'',checked:false,rows:tableRows(rows)},new:target.new,after:target.after,first:target.first});closePicker();return;
    }
    if(existing?.type==='table')block.text=existing.rows.map(row=>row.join('\t')).join('\n');
    delete block.rows;
    try{commit(target.new?(target.section?addSection(blocks,target.after,block,randomUUID()):insertBlock(blocks,target.after,block,target.first)):blocks.map(item=>item.id===block.id?block:item));pendingFocus.current=block.id;setActive(block.id);closePicker();}catch(e){setError(e.message);}
  }
  function move(direction,id=picker?.id){
    const index=blocks.findIndex(block=>block.id===id), target=index+direction;
    if(disabled||index<0||target<0||target>=blocks.length)return;
    pendingFocus.current=blocks[index].id; // 옮긴 블록에 입력 커서를 남긴다
    commit(moveInSections(blocks,blocks[index].id,direction));closePicker();
  }
  function duplicate(id=picker?.id){const block=blocks.find(item=>item.id===id);if(!block)return;try{commit(insertBlock(blocks,block.id,{...block,id:randomUUID(),...(block.rows?{rows:tableRows(block.rows)}:{})}));closePicker();}catch(e){setError(e.message);}}
  function deleteSelected(id=picker?.id){if(disabled||!id||blocks.length===1)return;commit(blocks.filter(block=>block.id!==id));closePicker();}
  function dropBlock(before){if(disabled||!dragging.current)return;const id=dragging.current;dragging.current=null;setDrop(null);commit(moveBlock(blocks,id,before));}
  function resizeTable(rows){try{setTable({...table,block:{...table.block,rows:tableRows(rows)}});setError('');}catch(e){setError(e.message);}}
  function saveTable(){try{const block={...table.block,rows:tableRows(table.block.rows)};commit(table.new?insertBlock(blocks,table.after,block,table.first):blocks.map(item=>item.id===block.id?block:item));setActive(block.id);setTable(null);}catch(e){setError(e.message);}}
  const focusBlock = id => { setSectionSel(null); setActive(id); };
  const ctx={active,disabled,askAI,setActive:focusBlock,setTable,removeEmpty,update,inputs,holdStart,holdEnd,changeText,skipSplit,closePicker,selections,splitAt};
  const orderedBlocks = previewOrder(blocks, [...pending.values()]);
  const blockIndexes = new Map(blocks.map((block, index) => [block.id, index]));
  const action=(label,icon,onPress,inactive=false)=><Pressable key={label} accessibilityRole="button" accessibilityLabel={label} disabled={disabled||inactive} onPress={onPress} style={[s.menuRow,(disabled||inactive)&&{opacity:.35}]}><Icon name={icon} size={18} color={c.muted}/><Text style={s.menuLabel}>{label}</Text></Pressable>;
  return <View style={{paddingTop:4,minHeight:280,marginLeft:-20}} onPointerCancel={()=>{dragging.current=null;setDrop(null);}}>
    {error?<Text accessibilityRole="alert" style={s.error}>{error}</Text>:null}
    {orderedBlocks.map((block, order) => {
      const prev = orderedBlocks[order - 1];
      const sectionGap = Boolean(prev && (prev.groupId ?? prev.id) !== (block.groupId ?? block.id));
      const key = sectionKey(block);
      const index = blockIndexes.get(block.id);
      const proposal = pending.get(block.id);
      const previewContext = proposal ? { ...ctx, disabled: true, askAI: undefined, holdStart: undefined } : ctx;
      return <View key={block.id} onPointerEnter={()=>{if(dragging.current){dragMoved.current ||= dragging.current!==block.id;setDrop(block.id);}}} onPointerUp={()=>dropBlock(block.id)} style={proposal ? { marginLeft: 20, paddingHorizontal: 8, paddingVertical: 4, borderWidth: 1, borderColor: c.accent, backgroundColor: c.surface, borderRadius: 6 } : { borderTopWidth: drop === block.id ? 2 : 0, borderTopColor: c.accent }}>
      {sectionGap&&<View style={{height:14}} />}
      <View style={{flexDirection:'row',alignItems:'center'}}>
        {!disabled&&!proposal&&(!showInlineControls||block.id!==active)&&(key?<Pressable accessibilityRole="button" accessibilityLabel="문단 선택" accessibilityState={{selected:sectionSel===key}} hitSlop={{left:12,right:6}} onPress={()=>{Keyboard.dismiss();setSectionSel(sectionSel===key?null:key);}} style={{width:20,alignSelf:'stretch',alignItems:'center'}}>{/* 문단 블록 표시: 같은 문단 문장들 왼쪽의 연한 회색 줄 (누르면 문단 선택) */}<View style={{width:2,flex:1,borderRadius:1,backgroundColor:c.subtle,opacity:sectionSel===key?1:.35}} /></Pressable>:<View style={{width:20}} />)}
        {showInlineControls&&!disabled&&!proposal&&block.id===active&&<Pressable accessibilityRole="button" accessibilityLabel={`블록 ${index+1} 메뉴와 끌어서 옮기기`} accessibilityHint={askAI?'길게 누르면 이 블록으로 AI에게 요청합니다':undefined} hitSlop={{ left: 12, right: 12 }} onLongPress={askAI&&(()=>askAI(index))} delayLongPress={450} onPress={()=>{if(dragMoved.current){dragMoved.current=false;return;}setActive(block.id);openAfterKeyboard({id:block.id});}} onPointerDown={event=>{if(Platform.OS==='web'&&event.nativeEvent?.button!==2){dragMoved.current=false;dragging.current=block.id;setActive(block.id);}}} onKeyDown={event=>{if(event.altKey&&['ArrowUp','ArrowDown'].includes(event.key)){event.preventDefault();move(event.key==='ArrowUp'?-1:1,block.id);}}} style={{width:20,minHeight:44,alignItems:'center',justifyContent:'center'}}><Text style={{color:c.muted,fontSize:18}}>⠿</Text></Pressable>}
        <View style={[{flex:1,minWidth:0},key&&{paddingLeft:6},sectionSel&&sectionSel===key&&{backgroundColor:c.surface}]}>
          {(proposal?.preview ?? [block]).map(item => React.createElement(BODIES[item.type] ?? TextBody, { key: item.id, block: item, index, ctx: previewContext }))}
        </View>
      </View>
      {pending.has(block.id)&&<View style={{flexDirection:'row',alignItems:'center',justifyContent:'flex-end',gap:4}}>{(proposal.deletes?[['삭제',true],['유지',false]]:[['수용',true],['거절',false]]).map(([label,accept])=><Pressable key={label} accessibilityRole="button" accessibilityLabel={`블록 ${index+1} AI 제안 ${label}`} disabled={disabled} onPress={()=>onDecide?.([block.id],accept)} style={{minHeight:44,minWidth:44,justifyContent:'center',paddingHorizontal:8,opacity:disabled?.4:1}}><Text style={s.linkText}>{label}</Text></Pressable>)}</View>}
      </View>;
    })}
    <SheetModal visible={!!picker} onClosed={focusPending} onClose={closePicker} label="블록 형식"><View style={s.handle}/><View style={s.titleRow}><Text style={s.sectionTitle}>{shown?.new?'블록 추가':'블록 설정'}</Text><Pressable accessibilityRole="button" accessibilityLabel="블록 형식 닫기" onPress={closePicker} style={s.iconButton}><Icon name="x" size={20} color={c.muted}/></Pressable></View><ScrollView keyboardShouldPersistTaps="handled"><View style={s.blockTypeGrid}>{BLOCK_TYPES.map(([type,label,icon])=><Pressable key={type} accessibilityRole="button" accessibilityLabel={`${label} 블록${shown?.new?' 추가':'으로 변경'}`} disabled={disabled} onPress={()=>choose(type)} style={s.blockTypeOption}><Icon name={icon} size={19} color={c.muted}/><Text style={s.rowTitle}>{label}</Text></Pressable>)}</View>{shown&&!shown.new&&<>{askAI&&action('AI에게 요청','sparkles',()=>{const id=picker?.id;if(!id)return;const index=blocks.findIndex(block=>block.id===id);closePicker();if(index>=0)askAI(index);})}{action('블록 위로 이동','chevronUp',()=>move(-1),blocks[0]?.id===shown.id)}{action('블록 아래로 이동','chevronDown',()=>move(1),blocks.at(-1)?.id===shown.id)}{action('블록 복제','copy',duplicate,blocks.length>=MAX_BLOCKS)}{action('블록 삭제','trash',deleteSelected,blocks.length===1)}</>}</ScrollView></SheetModal>
    <SheetModal visible={!!table} onClose={()=>setTable(null)} label="표 변경 검토"><View style={s.titleRow}><Text style={s.sectionTitle}>표 편집</Text><Pressable accessibilityRole="button" accessibilityLabel="표 편집 취소" onPress={()=>setTable(null)} style={s.iconButton}><Icon name="x" size={20} color={c.muted}/></Pressable></View><Text style={s.note}>확인 후 적용하기 전에는 원문이 바뀌지 않습니다.</Text>{error?<Text accessibilityRole="alert" style={s.error}>{error}</Text>:null}{table&&<ScrollView keyboardShouldPersistTaps="handled"><ScrollView horizontal keyboardShouldPersistTaps="handled"><View style={{borderTopWidth:1,borderLeftWidth:1,borderColor:c.line}}>{table.block.rows.map((row,r)=><View key={r} style={{flexDirection:'row'}}>{row.map((cell,col)=><TextInput {...inputColors} key={col} accessibilityLabel={`표 편집 ${r+1}행 ${col+1}열`} value={cell} multiline onChangeText={text=>resizeTable(table.block.rows.map((line,i)=>line.map((value,j)=>i===r&&j===col?text:value)))} style={{width:140,minHeight:44,borderRightWidth:1,borderBottomWidth:1,borderColor:c.line,padding:10,color:c.text,fontSize:16}}/>)}</View>)}</View></ScrollView><View style={{flexDirection:'row',flexWrap:'wrap',gap:12}}>{action('행 추가','plus',()=>resizeTable([...table.block.rows,Array(table.block.rows[0].length).fill('')]),table.block.rows.length>=50)}{action('열 추가','plus',()=>resizeTable(table.block.rows.map(row=>[...row,''])),table.block.rows[0].length>=20)}{action('마지막 행 삭제','minus',()=>resizeTable(table.block.rows.slice(0,-1)),table.block.rows.length===1)}{action('마지막 열 삭제','minus',()=>resizeTable(table.block.rows.map(row=>row.slice(0,-1))),table.block.rows[0].length===1)}</View><Pressable accessibilityRole="button" onPress={saveTable} style={s.primary}><Text style={s.primaryText}>확인 후 적용</Text></Pressable></ScrollView>}</SheetModal>
  </View>;
});
export default BlockEditor;
