import Select from './Select'
import ReviewLearning from './ReviewLearning'
import { useEffect, useState } from 'react'
import PaperEditor from './PaperEditor'
import PdfDownload from './PdfDownload'
import { plainText, formatQuestion, bloomLabel, paperSubject, sectionQuestions } from './paperText'
import QuestionContent from './QuestionContent'

const pretty = text => String(text || '').replaceAll('_', ' ')
export function StoredPaperPreview({ result, apiUrl, onSaved, onDeleted, displayNumber }) {
  const paper = result.paper
  const sections = [...new Set(paper.questions.map(q => q.marks))].sort((a,b) => a-b)
  const levels = ['K1', 'K2', 'K3', 'K4', 'K5', 'K6'].map(level => ({ level, count: paper.questions.filter(q => bloomLabel(q) === level).length }))
  const maxLevelCount = Math.max(1, ...levels.map(item => item.count))
  function download() {
    let number = 0
    const text = [paper.title, pretty(paper.subject), `Total: ${paper.totalMarks} marks`, ...sections.flatMap((m,i) => [`\nSECTION ${String.fromCharCode(65+i)} - ${m} MARKS`, ...sectionQuestions(paper.questions,m).map(q=>`${++number}. ${formatQuestion(q)}`)])].join('\n')
    const url = URL.createObjectURL(new Blob([text], {type:'text/plain;charset=utf-8'})), a=document.createElement('a')
    a.href=url; a.download=`question-paper-${result.id}.txt`; a.click(); URL.revokeObjectURL(url)
  }
  return <section className="paper-preview" aria-label="Retrieved question paper">
    <div className="section-heading"><div><span className="eyebrow">STORED PAPER {displayNumber ?? result.id}</span><h2>{plainText(paper.title)}</h2><p className="muted small">Saved {new Date(result.createdAt).toLocaleString()}</p></div><div className="preview-actions"><PaperEditor apiUrl={apiUrl} result={result} onSaved={onSaved} /><button className="text-button danger-text" onClick={onDeleted}>Delete paper</button><PdfDownload paper={paper} /><button className="secondary" onClick={()=>window.print()}>Print</button><button className="primary" onClick={download}>Download TXT</button></div></div>
    <ReviewLearning key={JSON.stringify(result.paper)} result={result} apiUrl={apiUrl} />
    <section className="stored-paper-overview" aria-label="Paper overview"><div className="stored-paper-overview-heading"><span className="eyebrow">PAPER SNAPSHOT</span><strong>At a glance</strong><span className="stored-paper-subject">{pretty(paper.subject)}</span></div><div className="stored-paper-stats"><div><strong>{paper.questions.length}</strong><span>Questions</span></div><div><strong>{paper.totalMarks}</strong><span>Total marks</span></div><div><strong>{sections.length}</strong><span>Mark sections</span></div></div><div className="stored-paper-levels"><span className="stored-paper-level-title">Bloom level coverage</span><div className="stored-paper-level-grid">{levels.map(({ level, count })=><div className={`stored-level level-${level.toLowerCase()}`} key={level}><span><b>{level}</b><span>{count}</span></span><i><i style={{width:`${count ? Math.max(8, count / maxLevelCount * 100) : 0}%`}} /></i></div>)}</div></div></section>
    <div className="paper-sheet"><div className="paper-header"><h2>{paperSubject(paper)}</h2><span>{paper.questions.length} questions | {paper.totalMarks} marks</span></div>{sections.map((m,i)=>{const start=1+paper.questions.filter(q=>q.marks<m).length;return <section className="paper-section" key={m}><div className="paper-section-heading"><h3>Section {String.fromCharCode(65+i)} - {m} {m===1?'mark':'marks'}</h3><span>{sectionQuestions(paper.questions,m).length} questions</span></div><ol className="paper-questions" start={start}>{sectionQuestions(paper.questions,m).map((q,j)=><li key={j}><span className="paper-question-number">{start+j}.</span><div><QuestionContent question={q} includeBloom={false} /></div><span className="paper-question-meta"><span className="paper-unit" aria-label={`Course outcome ${q.unit}`}>CO{q.unit}</span><strong className="paper-bloom" aria-label={`Bloom level ${bloomLabel(q)}`}>{bloomLabel(q)}</strong></span></li>)}</ol></section>})}<div className="paper-end">END OF QUESTION PAPER</div></div>
  </section>
}
export default function StoredPapers({ apiUrl, subjects }) {
  const [subject,setSubject]=useState(''), [search,setSearch]=useState(''), [page,setPage]=useState(1), [refresh,setRefresh]=useState(0)
  const [data,setData]=useState({items:[],total:0}), [error,setError]=useState(''), [loading,setLoading]=useState(true), [result,setResult]=useState(null)
  const [paperId,setPaperId]=useState(()=>window.location.hash.match(/^#stored-papers\/(\d+)$/)?.[1] || '')
  const [deleting,setDeleting]=useState(null), [deleted,setDeleted]=useState(null), [notice,setNotice]=useState(''), [paperNumber,setPaperNumber]=useState(null)
  useEffect(()=>{
    const changed=()=>setPaperId(window.location.hash.match(/^#stored-papers\/(\d+)$/)?.[1] || '')
    window.addEventListener('hashchange',changed)
    return ()=>window.removeEventListener('hashchange',changed)
  },[])
  useEffect(()=>{
    const controller=new AbortController()
    Promise.resolve().then(()=>{if(!controller.signal.aborted) {setLoading(true);setError('')}})
    const params=new URLSearchParams({page})
    if(subject) params.set('subject',subject)
    if(search.trim()) params.set('q',search.trim())
    const path=paperId?`/papers/saved/${paperId}`:`/papers/saved?${params}`
    const requests=[fetch(apiUrl+path,{signal:controller.signal})]
    if(paperId) requests.push(fetch(`${apiUrl}/papers/saved?page=1`,{signal:controller.signal}))
    Promise.all(requests).then(async responses=>{
      const response=responses[0]
      const body=await response.json()
      if(!response.ok) throw new Error(body.error || 'Could not load stored papers.')
      if(paperId) {
        setResult(body)
        const archive=await responses[1].json()
        const index=archive.items.findIndex(item=>String(item.id)===String(paperId))
        setPaperNumber(index<0?null:index+1)
      } else {setData(body);setResult(null)}
    }).catch(err=>{if(err.name!=='AbortError')setError(err.message==='Failed to fetch'?'Cannot reach the backend. Please retry.':err.message)})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false)})
    return ()=>controller.abort()
  },[apiUrl,subject,search,page,refresh,paperId])
  const filter=setter=>e=>{setter(e.target.value);setPage(1)}
  async function deletePaper(record) {
    const id=record.id, title=record.title || record.paper?.title || `Paper ${id}`
    if(!window.confirm(`Move the complete paper "${plainText(title)}" to the recycle bin?`)) return
    setDeleting(id); setError(''); setNotice('')
    try {
      const response=await fetch(`${apiUrl}/papers/saved/${id}`,{method:'DELETE'})
      const body=await response.json()
      if(!response.ok) throw new Error(body.error || 'Could not delete this paper.')
      setDeleted({id,title}); setNotice(`Paper "${plainText(title)}" moved to the recycle bin.`)
      if(String(id)===paperId) window.location.hash='stored-papers'
      setRefresh(n=>n+1)
    } catch(err) {setError(err.message==='Failed to fetch'?'Cannot reach the backend. Please retry.':err.message)}
    finally {setDeleting(null)}
  }
  async function restorePaper() {
    if(!deleted) return
    setDeleting(deleted.id); setError('')
    try {
      const response=await fetch(`${apiUrl}/papers/saved/${deleted.id}/restore`,{method:'POST'})
      const body=await response.json()
      if(!response.ok) throw new Error(body.error || 'Could not restore this paper.')
      setNotice(`Paper "${plainText(deleted.title)}" restored.`); setDeleted(null); setRefresh(n=>n+1)
    } catch(err) {setError(err.message==='Failed to fetch'?'Cannot reach the backend. Please retry.':err.message)}
    finally {setDeleting(null)}
  }
  return <>{!paperId && <section className="archive-overview" aria-label="Paper archive overview"><div className="archive-overview-copy"><span className="eyebrow">EXAMINATION ARCHIVE</span><h2>Your papers, ready when you need them.</h2><p>Revisit, edit, print, or download every saved assessment from one place.</p></div><div className="archive-overview-stats"><div><strong>{data.total}</strong><span>saved {data.total === 1 ? 'paper' : 'papers'}</span></div><div><strong>{subjects.length}</strong><span>subjects</span></div></div></section>}<div className="stored-paper-controls">{paperId ? <button className="secondary" onClick={()=>{window.location.hash='stored-papers'}}>Back to stored papers</button> : <div className="filter-bar"><input aria-label="Search stored papers" maxLength="120" placeholder="Search paper titles" value={search} onChange={filter(setSearch)} /><Select aria-label="Stored paper subject" value={subject} onChange={filter(setSubject)}><option value="">All subjects</option>{subjects.map(s=><option value={s} key={s}>{pretty(s)}</option>)}</Select><button className="secondary" onClick={()=>setRefresh(n=>n+1)}>Refresh papers</button></div>}</div>
    {notice && <div className="saved-notice" role="status">{notice}{deleted && <button className="text-button" disabled={deleting===deleted.id} onClick={restorePaper}>Undo</button>}</div>}
    {error ? <div className="empty-state" role="alert"><h2>Could not retrieve papers</h2><p>{error}</p><button className="secondary" onClick={()=>setRefresh(n=>n+1)}>Retry</button></div> : loading ? <p role="status">Loading stored papers...</p> : paperId && result ? <StoredPaperPreview result={result} apiUrl={apiUrl} onSaved={setResult} onDeleted={()=>deletePaper(result)} displayNumber={paperNumber} /> : <><p className="muted small stored-paper-count">{data.total} stored {data.total === 1 ? 'paper' : 'papers'}</p>{data.items.length ? <div className="stored-paper-grid">{data.items.map((p,index)=><article className="panel stored-paper-card" key={p.id}><span className="eyebrow">PAPER {((page-1)*20)+index+1}</span><h2>{plainText(p.title)}</h2><p className="subject-label">{pretty(p.subject)}</p><div className="paper-summary"><span>{p.count} questions</span><strong>{p.totalMarks} marks</strong></div><p className="muted small">{new Date(p.createdAt).toLocaleString()}</p><div className="stored-paper-actions"><button className="primary" onClick={()=>{window.location.hash=`stored-papers/${p.id}`}}>Open paper</button><button className="text-button danger-text" disabled={deleting===p.id} onClick={()=>deletePaper(p)}>{deleting===p.id?'Deleting...':'Delete paper'}</button></div></article>)}</div> : <div className="empty-state"><h2>No stored papers</h2><p>{subject || search ? 'Try another subject or search.' : 'Create a question paper. Completed papers are saved here automatically.'}</p></div>}<div className="pagination"><button className="secondary" disabled={page===1} onClick={()=>setPage(p=>p-1)}>Previous papers</button><span>Page {page}</span><button className="secondary" disabled={page*20>=data.total} onClick={()=>setPage(p=>p+1)}>Next papers</button></div></>}
  </>
}
