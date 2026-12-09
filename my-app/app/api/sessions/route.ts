
import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { verifySessionToken } from '@/lib/auth-session';

const SCHOOL_ID = 'sch_happy_home';

const VIEW_ROLES = [
  'super_admin',
  'school_admin',
  'head_teacher',
  'class_teacher',
];

const MANAGE_ROLES = [
  'super_admin',
  'school_admin',
  'head_teacher',
];

type AuthUser = {
  id: string;
  school_id: string;
  status: string;
  role: string;
};

// Verify the user's login and account status.
async function getAuthenticatedUser(request: NextRequest) {
  const token = request.cookies.get('school_session')?.value;

  if (!token) return null;

  const session = await verifySessionToken(token);

  if (
    !session?.userId ||
    !session?.schoolId ||
    session.schoolId !== SCHOOL_ID
  ) {
    return null;
  }

  const { data: user, error } = await supabase
    .from('users')
    .select('id, school_id, status, role')
    .eq('id', session.userId)
    .eq('school_id', session.schoolId)
    .maybeSingle();

  if (error) {
    console.error('Session authentication database error:', error);
    return null;
  }

  if (!user || user.status !== 'active') {
    return null;
  }

  return user as AuthUser;
}

// Get all academic session IDs belonging to this school.
async function getSchoolSessionIds() {
  const { data, error } = await supabase
    .from('academic_sessions')
    .select('id')
    .eq('school_id', SCHOOL_ID);

  if (error) throw error;

  return (data || []).map((session) => session.id);
}

// GET: All authorized staff can view sessions and terms.
export async function GET(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser(request);

    if (!user || !VIEW_ROLES.includes(user.role)) {
      return NextResponse.json(
        { error: 'Unauthorized. Please log in.' },
        { status: 401 }
      );
    }

    const { data: sessionsData, error: sessionsError } = await supabase
      .from('academic_sessions')
      .select('*')
      .eq('school_id', SCHOOL_ID)
      .order('name');

    if (sessionsError) throw sessionsError;

    const sessionIds = (sessionsData || []).map(
      (session) => session.id
    );

    let termsData: any[] = [];

    if (sessionIds.length > 0) {
      const { data, error } = await supabase
        .from('academic_terms')
        .select('*')
        .in('session_id', sessionIds)
        .order('name');

      if (error) throw error;

      termsData = data || [];
    }

    const sessions = (sessionsData || []).map((s) => ({
      id: s.id,
      schoolId: s.school_id,
      name: s.name,
      isCurrent: s.is_current,
      startDate: s.start_date || '',
      endDate: s.end_date || '',
    }));

    const terms = termsData.map((t) => ({
      id: t.id,
      sessionId: t.session_id,
      name: t.name,
      isCurrent: t.is_current,
      nextTermBegins: t.next_term_begins || '',
      nextTermFees: Number(t.next_term_fees || 0),
      isLocked: Boolean(t.is_locked),
      totalSchoolDays: Number(t.total_school_days || 60),
    }));

    return NextResponse.json({
      sessions,
      terms,
      currentSession:
        sessions.find((s) => s.isCurrent) || sessions[0] || null,
      currentTerm:
        terms.find((t) => t.isCurrent) || terms[0] || null,
    });
  } catch (error) {
    console.error('Fetch sessions error:', error);

    return NextResponse.json(
      { error: 'Failed to fetch sessions and terms' },
      { status: 500 }
    );
  }
}

// POST: Only administrators and the Head Teacher can create sessions.
export async function POST(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser(request);

    if (!user) {
      return NextResponse.json(
        { error: 'Unauthorized. Please log in.' },
        { status: 401 }
      );
    }

    if (!MANAGE_ROLES.includes(user.role)) {
      return NextResponse.json(
        { error: 'You do not have permission to create academic sessions.' },
        { status: 403 }
      );
    }

    const body = await request.json();
    const { action } = body;

    if (action !== 'create_session') {
      return NextResponse.json(
        { error: 'Invalid action' },
        { status: 400 }
      );
    }

    const sessionName =
      typeof body.name === 'string' ? body.name.trim() : '';

    if (!sessionName) {
      return NextResponse.json(
        { error: 'Session name is required (e.g. 2026/2027)' },
        { status: 400 }
      );
    }

    const sessionId = `ses_${Date.now()}_${Math.random()
      .toString(36)
      .substring(2, 6)}`;

    const isCurrent = Boolean(body.isCurrent);

    if (isCurrent) {
      const sessionIds = await getSchoolSessionIds();

      const { error: sessionResetError } = await supabase
        .from('academic_sessions')
        .update({ is_current: false })
        .eq('school_id', SCHOOL_ID);

      if (sessionResetError) throw sessionResetError;

      if (sessionIds.length > 0) {
        const { error: termResetError } = await supabase
          .from('academic_terms')
          .update({ is_current: false })
          .in('session_id', sessionIds);

        if (termResetError) throw termResetError;
      }
    }

    const { data: session, error: sessionError } = await supabase
      .from('academic_sessions')
      .insert({
        id: sessionId,
        school_id: SCHOOL_ID,
        name: sessionName,
        is_current: isCurrent,
        start_date: body.startDate || '2026-09-01',
        end_date: body.endDate || '2027-07-20',
      })
      .select()
      .single();

    if (sessionError) throw sessionError;

    const termNames = [
      'First Term',
      'Second Term',
      'Third Term',
    ];

    const createdTerms = termNames.map((name, index) => ({
      id: `term_${index + 1}_${sessionId}`,
      session_id: sessionId,
      name,
      is_current: index === 0 && isCurrent,
      next_term_begins: '',
      next_term_fees: 0,
      is_locked: false,
      total_school_days: 60,
    }));

    const { data: terms, error: termsError } = await supabase
      .from('academic_terms')
      .insert(createdTerms)
      .select();

    if (termsError) throw termsError;

    return NextResponse.json({
      success: true,
      session,
      terms,
    });
  } catch (error) {
    console.error('Create session error:', error);

    return NextResponse.json(
      { error: 'Failed to create session' },
      { status: 500 }
    );
  }
}

// PUT: Only administrators and the Head Teacher can update sessions and terms.
export async function PUT(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser(request);

    if (!user) {
      return NextResponse.json(
        { error: 'Unauthorized. Please log in.' },
        { status: 401 }
      );
    }

    if (!MANAGE_ROLES.includes(user.role)) {
      return NextResponse.json(
        { error: 'You do not have permission to update academic sessions or terms.' },
        { status: 403 }
      );
    }

    const body = await request.json();

    const {
      action,
      sessionId,
      termId,
      isLocked,
      nextTermBegins,
      nextTermFees,
    } = body;

    const sessionIds = await getSchoolSessionIds();

    if (action === 'set_current_session') {
      if (
        typeof sessionId !== 'string' ||
        !sessionIds.includes(sessionId)
      ) {
        return NextResponse.json(
          { error: 'Invalid academic session.' },
          { status: 404 }
        );
      }

      const { error: resetError } = await supabase
        .from('academic_sessions')
        .update({ is_current: false })
        .eq('school_id', SCHOOL_ID);

      if (resetError) throw resetError;

      const { error } = await supabase
        .from('academic_sessions')
        .update({ is_current: true })
        .eq('id', sessionId)
        .eq('school_id', SCHOOL_ID);

      if (error) throw error;

      if (sessionIds.length > 0) {
        const { error: termResetError } = await supabase
          .from('academic_terms')
          .update({ is_current: false })
          .in('session_id', sessionIds);

        if (termResetError) throw termResetError;
      }

      return NextResponse.json({ success: true });
    }

    if (action === 'set_current_term') {
      if (typeof termId !== 'string') {
        return NextResponse.json(
          { error: 'A valid term is required.' },
          { status: 400 }
        );
      }

      const { data: term, error: termError } = await supabase
        .from('academic_terms')
        .select('id, session_id')
        .eq('id', termId)
        .maybeSingle();

      if (termError) throw termError;

      if (!term || !sessionIds.includes(term.session_id)) {
        return NextResponse.json(
          { error: 'Term not found.' },
          { status: 404 }
        );
      }

      const { error: resetError } = await supabase
        .from('academic_terms')
        .update({ is_current: false })
        .eq('session_id', term.session_id);

      if (resetError) throw resetError;

      const { error } = await supabase
        .from('academic_terms')
        .update({ is_current: true })
        .eq('id', termId)
        .eq('session_id', term.session_id);

      if (error) throw error;

      return NextResponse.json({ success: true });
    }

    if (action === 'update_term') {
      if (typeof termId !== 'string') {
        return NextResponse.json(
          { error: 'A valid term is required.' },
          { status: 400 }
        );
      }

      const updates: Record<string, unknown> = {};

      if (isLocked !== undefined) {
        updates.is_locked = Boolean(isLocked);
      }

      if (nextTermBegins !== undefined) {
        updates.next_term_begins = nextTermBegins;
      }

      if (nextTermFees !== undefined) {
        const fees = Number(nextTermFees);

        if (!Number.isFinite(fees) || fees < 0) {
          return NextResponse.json(
            { error: 'Please enter a valid school fee amount.' },
            { status: 400 }
          );
        }

        updates.next_term_fees = fees;
      }

      if (Object.keys(updates).length === 0) {
        return NextResponse.json(
          { error: 'No term information was provided to update.' },
          { status: 400 }
        );
      }

      const { data: term, error } = await supabase
        .from('academic_terms')
        .update(updates)
        .eq('id', termId)
        .in('session_id', sessionIds)
        .select()
        .maybeSingle();

      if (error) throw error;

      if (!term) {
        return NextResponse.json(
          { error: 'Term not found.' },
          { status: 404 }
        );
      }

      return NextResponse.json({
        success: true,
        term,
      });
    }

    return NextResponse.json(
      { error: 'Invalid action' },
      { status: 400 }
    );
  } catch (error) {
    console.error('Update session/term error:', error);

    return NextResponse.json(
      { error: 'Failed to update session or term' },
      { status: 500 }
    );
  }
}
