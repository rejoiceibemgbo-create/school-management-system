
import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { verifySessionToken } from '@/lib/auth-session';

const SCHOOL_ID = 'sch_happy_home';

const VIEW_ROLES = [
  'super_admin',
  'school_admin',
  'head_teacher',
];

const MANAGE_ROLES = [
  'super_admin',
  'school_admin',
];

async function getAuthenticatedUser(request: NextRequest) {
  const token = request.cookies.get('school_session')?.value;

  if (!token) return null;

  const session = verifySessionToken(token);

  if (!session || session.schoolId !== SCHOOL_ID) {
    return null;
  }

  const { data: user, error } = await supabase
    .from('users')
    .select('id, school_id, status, role, full_name')
    .eq('id', session.userId)
    .eq('school_id', SCHOOL_ID)
    .maybeSingle();

  if (error || !user || user.status !== 'active') {
    return null;
  }

  return user;
}

function mapSchool(school: any) {
  if (!school) return null;

  return {
    id: school.id,
    name: school.name,
    motto: school.motto,
    address: school.address,
    phone: school.phone,
    email: school.email,
    logoUrl: school.logo_url,
    headTeacher: school.head_teacher,
    updatedAt: school.updated_at,
  };
}

function mapGradingScale(item: any) {
  return {
    id: item.id,
    minScore: Number(item.min_score),
    maxScore: Number(item.max_score),
    grade: item.grade,
    remark: item.remark,
  };
}

// GET: Only administrators and the Head Teacher can view settings.
export async function GET(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser(request);

    if (!user || !VIEW_ROLES.includes(user.role)) {
      return NextResponse.json(
        { error: 'Unauthorized. Please log in.' },
        { status: 401 }
      );
    }

    const [
      schoolRes,
      gradingRes,
      auditRes,
      studentsRes,
      classesRes,
      subjectsRes,
      scoresRes,
      usersRes,
    ] = await Promise.all([
      supabase
        .from('schools')
        .select('*')
        .eq('id', SCHOOL_ID)
        .maybeSingle(),

      supabase
        .from('grading_scale')
        .select('*')
        .order('min_score'),

      supabase
        .from('audit_logs')
        .select('*')
        .eq('school_id', SCHOOL_ID)
        .order('created_at', { ascending: false })
        .limit(50),

      supabase
        .from('students')
        .select('id', { count: 'exact', head: true })
        .eq('school_id', SCHOOL_ID),

      supabase
        .from('classes')
        .select('id', { count: 'exact', head: true })
        .eq('school_id', SCHOOL_ID),

      supabase
        .from('subjects')
        .select('id', { count: 'exact', head: true })
        .eq('school_id', SCHOOL_ID),

      supabase
        .from('scores')
        .select('id', { count: 'exact', head: true })
        .eq('school_id', SCHOOL_ID),

      supabase
        .from('users')
        .select('id', { count: 'exact', head: true })
        .eq('school_id', SCHOOL_ID),
    ]);

    if (schoolRes.error) throw schoolRes.error;
    if (gradingRes.error) throw gradingRes.error;
    if (auditRes.error) throw auditRes.error;
    if (studentsRes.error) throw studentsRes.error;
    if (classesRes.error) throw classesRes.error;
    if (subjectsRes.error) throw subjectsRes.error;
    if (scoresRes.error) throw scoresRes.error;
    if (usersRes.error) throw usersRes.error;

    return NextResponse.json({
      school: mapSchool(schoolRes.data),

      gradingScale: (gradingRes.data || []).map(mapGradingScale),

      auditLogs: (auditRes.data || []).map((log) => ({
        id: log.id,
        schoolId: log.school_id,
        userId: log.user_id,
        userName: log.user_name,
        action: log.action,
        entityType: log.entity_type,
        entityId: log.entity_id,
        details: log.details,
        createdAt: log.created_at,
      })),

      stats: {
        totalStudents: studentsRes.count || 0,
        totalClasses: classesRes.count || 0,
        totalSubjects: subjectsRes.count || 0,
        totalScores: scoresRes.count || 0,
        totalUsers: usersRes.count || 0,
      },
    });
  } catch (error) {
    console.error('Fetch settings error:', error);

    return NextResponse.json(
      { error: 'Failed to fetch settings' },
      { status: 500 }
    );
  }
}

// PUT: Only School Admin and Super Admin can change settings.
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
        { error: 'You do not have permission to change school settings.' },
        { status: 403 }
      );
    }

    const body = await request.json();
    const { section } = body;

    if (section === 'school') {
      const school = body.school || {};

      const { data, error } = await supabase
        .from('schools')
        .update({
          name: school.name,
          motto: school.motto,
          address: school.address,
          phone: school.phone,
          email: school.email,
          logo_url: school.logoUrl,
          head_teacher: school.headTeacher,
          updated_at: new Date().toISOString(),
        })
        .eq('id', SCHOOL_ID)
        .select()
        .single();

      if (error) throw error;

      const { error: auditError } = await supabase
        .from('audit_logs')
        .insert({
          school_id: SCHOOL_ID,
          user_id: user.id,
          user_name: user.full_name || 'Administrator',
          action: 'UPDATE_SCHOOL_SETTINGS',
          entity_type: 'school',
          entity_id: SCHOOL_ID,
          details: 'Updated school branding and contact profile',
        });

      if (auditError) {
        console.error('School settings audit error:', auditError);
      }

      return NextResponse.json({
        success: true,
        school: mapSchool(data),
      });
    }

    if (section === 'grading_scale') {
      if (!Array.isArray(body.gradingScale) || body.gradingScale.length === 0) {
        return NextResponse.json(
          { error: 'Invalid grading scale data' },
          { status: 400 }
        );
      }

      const gradingRows = body.gradingScale.map((item: any) => ({
        id: item.id,
        min_score: Number(item.minScore),
        max_score: Number(item.maxScore),
        grade: item.grade,
        remark: item.remark,
      }));

      const invalidRow = gradingRows.some((item: any) =>
        !item.id ||
        !Number.isFinite(item.min_score) ||
        !Number.isFinite(item.max_score) ||
        item.min_score < 0 ||
        item.max_score > 100 ||
        item.min_score > item.max_score ||
        !item.grade ||
        !item.remark
      );

      if (invalidRow) {
        return NextResponse.json(
          { error: 'Please provide valid grading scale values.' },
          { status: 400 }
        );
      }

      const { error: saveError } = await supabase
        .from('grading_scale')
        .upsert(gradingRows, { onConflict: 'id' });

      if (saveError) throw saveError;

      const { data, error } = await supabase
        .from('grading_scale')
        .select('*')
        .order('min_score');

      if (error) throw error;

      const { error: auditError } = await supabase
        .from('audit_logs')
        .insert({
          school_id: SCHOOL_ID,
          user_id: user.id,
          user_name: user.full_name || 'Administrator',
          action: 'UPDATE_GRADING_SCALE',
          entity_type: 'grading',
          entity_id: null,
          details: 'Updated academic grading scale',
        });

      if (auditError) {
        console.error('Grading scale audit error:', auditError);
      }

      return NextResponse.json({
        success: true,
        gradingScale: (data || []).map(mapGradingScale),
      });
    }

    return NextResponse.json(
      { error: 'Invalid section' },
      { status: 400 }
    );
  } catch (error) {
    console.error('Update settings error:', error);

    return NextResponse.json(
      { error: 'Failed to update settings' },
      { status: 500 }
    );
  }
}

// POST: Only School Admin and Super Admin can perform backup operations.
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
        { error: 'You do not have permission to perform backup operations.' },
        { status: 403 }
      );
    }

    const body = await request.json();
    const { action } = body;

    if (action === 'backup') {
      const tables = [
        'schools',
        'users',
        'classes',
        'teacher_class_assignments',
        'subjects',
        'academic_sessions',
        'academic_terms',
        'students',
        'scores',
        'conduct_assessments',
        'attendance_records',
        'report_comments',
        'grading_scale',
        'result_approvals',
        'audit_logs',
        'staff_audit_logs',
      ];

      const backupData: Record<string, any[]> = {};

      for (const table of tables) {
        const { data, error } = await supabase
          .from(table)
          .select('*');

        if (error) throw error;

        backupData[table] = data || [];
      }

      return NextResponse.json({
        backupData,
        timestamp: new Date().toISOString(),
        schoolName: 'HAPPY HOME EDUCATIONAL CENTRE',
      });
    }

    if (action === 'restore') {
      const { backupData } = body;

      if (!backupData || typeof backupData !== 'object') {
        return NextResponse.json(
          { error: 'Invalid backup file structure' },
          { status: 400 }
        );
      }

      return NextResponse.json(
        {
          error: 'Database restore is not enabled yet. Please contact your system administrator.',
        },
        { status: 501 }
      );
    }

    return NextResponse.json(
      { error: 'Invalid action' },
      { status: 400 }
    );
  } catch (error) {
    console.error('Settings request error:', error);

    return NextResponse.json(
      { error: 'Failed to process request' },
      { status: 500 }
    );
  }
}
