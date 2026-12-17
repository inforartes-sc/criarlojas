import { NextResponse } from 'next/server'
import { getAdminSupabase, supabase } from '@/lib/supabase'

// Vercel API base URL
const VERCEL_API_URL = 'https://api.vercel.com'

async function isDomainUsedByAnotherStore(targetDomain: string, currentStoreId?: string): Promise<boolean> {
  try {
    const clean = targetDomain.trim().toLowerCase()
    if (!clean) return false

    const client = process.env.SUPABASE_SERVICE_ROLE_KEY ? getAdminSupabase() : supabase
    let query = client
      .from('stores')
      .select('id')
      .eq('custom_domain', clean)
      .limit(1)

    if (currentStoreId) {
      query = query.neq('id', currentStoreId)
    }

    const { data } = await query
    return Boolean(data && data.length > 0)
  } catch (err) {
    console.error('Erro ao verificar uso do domínio em outras lojas:', err)
    return false
  }
}

export async function POST(request: Request) {
  try {
    const { domain, action, oldDomain, storeId } = await request.json()

    const token = process.env.VERCEL_TOKEN
    const projectId = process.env.VERCEL_PROJECT_ID

    if (!token || !projectId) {
      console.log('Modo de desenvolvimento ou variáveis da Vercel ausentes. Simulando sucesso do domínio.')
      return NextResponse.json(
        { success: true, mock: true, message: 'Modo Desenvolvimento: Domínio simulado com sucesso!' }
      )
    }

    if (!domain) {
      return NextResponse.json({ error: 'Domínio é obrigatório.' }, { status: 400 })
    }

    // 1. Se houver um domínio antigo configurado e ele for diferente do novo, removemos da Vercel (apenas se nenhuma outra loja o usa)
    if (action === 'add' && oldDomain && oldDomain !== domain) {
      try {
        const usedElsewhere = await isDomainUsedByAnotherStore(oldDomain, storeId)
        if (!usedElsewhere) {
          console.log(`Removendo domínio antigo da Vercel: ${oldDomain}`)
          await fetch(`${VERCEL_API_URL}/v9/projects/${projectId}/domains/${oldDomain}`, {
            method: 'DELETE',
            headers: {
              Authorization: `Bearer ${token}`,
            },
          })
        } else {
          console.log(`Domínio antigo ${oldDomain} ainda está em uso por outra loja. Remoção na Vercel ignorada.`)
        }
      } catch (err) {
        console.error('Erro ao deletar domínio antigo da Vercel:', err)
      }
    }

    // 2. Executa a ação solicitada (add / remove)
    if (action === 'add') {
      console.log(`Adicionando novo domínio na Vercel: ${domain}`)
      const response = await fetch(`${VERCEL_API_URL}/v9/projects/${projectId}/domains`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ name: domain }),
      })

      const data = await response.json()

      if (!response.ok) {
        // Se o domínio já existir no projeto, não consideramos um erro impeditivo
        if (data.error?.code === 'domain_already_in_use') {
          return NextResponse.json({ success: true, message: 'Domínio já configurado no projeto.' })
        }
        throw new Error(data.error?.message || 'Erro ao adicionar domínio na Vercel')
      }

      return NextResponse.json({ success: true, data })
    } else if (action === 'remove') {
      // Proteção: não remove da Vercel se outra loja (ex: loja original de um clone) ainda usa esse domínio
      const usedElsewhere = await isDomainUsedByAnotherStore(domain, storeId)
      if (usedElsewhere) {
        console.log(`Domínio ${domain} pertence a outra loja. Desvinculando apenas desta loja sem remover da Vercel.`)
        return NextResponse.json({
          success: true,
          skipped: true,
          message: 'Domínio mantido na Vercel pois está vinculado a outra loja.'
        })
      }

      console.log(`Removendo domínio da Vercel: ${domain}`)
      const response = await fetch(`${VERCEL_API_URL}/v9/projects/${projectId}/domains/${domain}`, {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      })

      const data = await response.json().catch(() => ({}))

      if (!response.ok) {
        // Se o domínio não estiver cadastrado no projeto, consideramos a remoção um sucesso
        if (response.status === 404 || data.error?.code === 'not_found') {
          return NextResponse.json({ success: true, message: 'Domínio não estava cadastrado no projeto Vercel.' })
        }
        // Se o token da Vercel estiver sem permissão/expirado, não bloqueia a remoção do domínio no banco da loja
        if (response.status === 401 || response.status === 403 || data.error?.code === 'forbidden' || data.error?.message === 'Not authorized') {
          console.warn(`Sem autorização na Vercel ao remover ${domain} (${data.error?.message}). Permitindo desvinculação local.`)
          return NextResponse.json({
            success: true,
            warning: 'Domínio desvinculado da loja, mas o token da Vercel não autorizou a remoção automática lá.',
            vercelError: data.error?.message || 'Not authorized'
          })
        }
        throw new Error(data.error?.message || 'Erro ao remover domínio na Vercel')
      }

      return NextResponse.json({ success: true, data })
    }

    return NextResponse.json({ error: 'Ação inválida.' }, { status: 400 })
  } catch (error: any) {
    console.error('Erro na rota de domínios:', error.message)
    return NextResponse.json({ error: error.message || 'Erro interno do servidor.' }, { status: 500 })
  }
}
