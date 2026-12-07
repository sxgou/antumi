import { useEffect, useId, useRef } from 'react'
import { useOccludesBrowser } from '../browser-occlusion'
import { t } from '../i18n'
import sponsorWechat from '../assets/sponsor-wechat.jpg'
import sponsorAlipay from '../assets/sponsor-alipay.jpg'
import { CloseIcon } from './icons'

export function SponsorDialog({ onClose }: { onClose: () => void }) {
  useOccludesBrowser()
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const descriptionId = useId()
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  return <dialog ref={dialog} className="modal sponsor-dialog" aria-labelledby={titleId} aria-describedby={descriptionId}
    onCancel={(event) => { event.preventDefault(); onClose() }}
    onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
    <div className="modal-body">
      <header className="modal-header"><h2 id={titleId}>{t('SupportSettings.sponsor')}</h2><button type="button" className="icon-button modal-close" aria-label={t('BackdropPicker.close')} onClick={onClose}><CloseIcon /></button></header>
      <p id={descriptionId} className="sponsor-description">{t('SupportSettings.sponsorNote')}</p>
      <div className="sponsor-codes">
        <figure>
          <img src={sponsorWechat} alt={t('SupportSettings.sponsorWechatQr')} />
          <figcaption>{t('SupportSettings.sponsorWechat')}</figcaption>
        </figure>
        <figure>
          <img src={sponsorAlipay} alt={t('SupportSettings.sponsorAlipayQr')} />
          <figcaption>{t('SupportSettings.sponsorAlipay')}</figcaption>
        </figure>
      </div>
    </div>
  </dialog>
}
