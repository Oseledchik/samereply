// Short terms, linked from the footers only. The price itself lives on the homepage.
const copy = {
  en: ['Terms', 'December 26, 2026', [
    ['Free version', 'You can use the free version for as long as you like. Try it before you subscribe to Plus.'],
    ['SameReply Plus', 'Plus costs $5 a month. The subscription renews every month until you cancel it, which you can do at any time. Plus keeps working until the end of the month you’ve paid for. If you paid for a month without automatic renewal, Plus simply ends when the month does.'],
    ['Payments', 'Card payments are handled by Dodo Payments, payments in Telegram by Tribute. Payments for Plus are non-refundable, except where the law or the payment service’s rules require a refund. If you subscribed in the Mac App Store, Apple handles payments and refunds.'],
    ['The app', 'SameReply is free software under the <a href="https://github.com/Oseledchik/samereply/blob/main/LICENSE">GPL-3.0 license</a> and comes without warranty. WhatsApp, your email provider and the AI service you connect have their own terms.'],
    ['Questions', '<a href="{support}">Contact support</a>.']]],
  ru: ['Условия', '26 декабря 2026 года', [
    ['Бесплатная версия', 'Бесплатной версией можно пользоваться сколько угодно. Попробуйте её, прежде чем подключать Plus.'],
    ['SameReply Plus', 'Plus стоит $5 в месяц. Подписка продлевается каждый месяц, пока вы её не отмените. Отменить можно в любой момент, Plus будет работать до конца оплаченного месяца. Если вы оплатили месяц без автопродления, Plus просто закончится вместе с ним.'],
    ['Оплата', 'Платежи картой принимает Dodo Payments, платежи в Telegram — Tribute. Оплата Plus не возвращается, кроме случаев, когда возврата требует закон или правила платёжного сервиса. Если вы оформили подписку в Mac App Store, оплатой и возвратами занимается Apple.'],
    ['Приложение', 'SameReply — свободная программа по <a href="https://github.com/Oseledchik/samereply/blob/main/LICENSE">лицензии GPL-3.0</a>, она предоставляется без гарантий. У WhatsApp, почтового сервиса и подключённого ИИ-сервиса действуют свои условия.'],
    ['Вопросы', '<a href="{support}">Напишите в поддержку</a>.']]],
  es: ['Condiciones', '26 de diciembre de 2026', [
    ['Versión gratuita', 'Podés usar la versión gratuita todo el tiempo que quieras. Probala antes de suscribirte a Plus.'],
    ['SameReply Plus', 'Plus cuesta US$5 por mes. La suscripción se renueva cada mes hasta que la canceles, y podés hacerlo cuando quieras. Plus sigue activo hasta el final del mes pagado. Si pagaste un mes sin renovación automática, Plus termina junto con ese mes.'],
    ['Pagos', 'Dodo Payments procesa los pagos con tarjeta y Tribute, los pagos en Telegram. Los pagos de Plus no son reembolsables, salvo cuando lo exijan la ley o las reglas del servicio de pago. Si te suscribiste en la Mac App Store, Apple se encarga de los pagos y reembolsos.'],
    ['La aplicación', 'SameReply es software libre con <a href="https://github.com/Oseledchik/samereply/blob/main/LICENSE">licencia GPL-3.0</a> y se ofrece sin garantía. WhatsApp, tu proveedor de correo y el servicio de IA que conectes tienen sus propias condiciones.'],
    ['Consultas', '<a href="{support}">Escribí a soporte</a>.']]],
  pt: ['Termos', '26 de dezembro de 2026', [
    ['Versão gratuita', 'Você pode usar a versão gratuita pelo tempo que quiser. Experimente antes de assinar o Plus.'],
    ['SameReply Plus', 'O Plus custa US$ 5 por mês. A assinatura é renovada todo mês até você cancelar, o que pode ser feito a qualquer momento. O Plus continua ativo até o fim do mês pago. Se você pagou um mês sem renovação automática, o Plus termina junto com ele.'],
    ['Pagamentos', 'A Dodo Payments processa os pagamentos com cartão e a Tribute, os pagamentos no Telegram. Os pagamentos do Plus não são reembolsáveis, exceto quando a lei ou as regras do serviço de pagamento exigirem. Se você assinou pela Mac App Store, a Apple cuida dos pagamentos e reembolsos.'],
    ['O aplicativo', 'O SameReply é um software livre com <a href="https://github.com/Oseledchik/samereply/blob/main/LICENSE">licença GPL-3.0</a> e é oferecido sem garantia. O WhatsApp, seu provedor de e-mail e o serviço de IA conectado têm seus próprios termos.'],
    ['Dúvidas', '<a href="{support}">Fale com o suporte</a>.']]],
  fr: ['Conditions', '26 décembre 2026', [
    ['Version gratuite', 'Vous pouvez utiliser la version gratuite aussi longtemps que vous le souhaitez. Essayez-la avant de vous abonner à Plus.'],
    ['SameReply Plus', 'Plus coûte 5 $ US par mois. L’abonnement se renouvelle chaque mois jusqu’à sa résiliation, possible à tout moment. Plus reste actif jusqu’à la fin du mois payé. Si vous avez payé un mois sans renouvellement automatique, Plus s’arrête à la fin de ce mois.'],
    ['Paiements', 'Dodo Payments traite les paiements par carte et Tribute les paiements dans Telegram. Les paiements de Plus ne sont pas remboursables, sauf si la loi ou les règles du service de paiement l’exigent. Si vous vous êtes abonné sur le Mac App Store, Apple gère les paiements et les remboursements.'],
    ['L’application', 'SameReply est un logiciel libre sous <a href="https://github.com/Oseledchik/samereply/blob/main/LICENSE">licence GPL-3.0</a>, fourni sans garantie. WhatsApp, votre messagerie et le service d’IA que vous connectez ont leurs propres conditions.'],
    ['Questions', '<a href="{support}">Contactez l’assistance</a>.']]],
};

export const termsTitle = lang => copy[lang][0];
export function termsPage(lang, support) {
  const [title, date, sections] = copy[lang];
  return {title, date, body:sections.map(([name,text]) => `<h2>${name}</h2><p>${text.replace('{support}',support)}</p>`).join('\n')};
}
